// Inline mark layout shared by the loader and the serialiser.
//
// Markdown cannot put whitespace directly inside an emphasis delimiter ("** bold**" is not bold), and
// marks must nest. normalizeSegments() decides, deterministically, which marks each piece of text
// carries and in which order marks are opened; the serialiser emits exactly that, and the loader
// applies the same normalisation, so load -> save -> load is stable.
import { Node as PMNode, Mark, Fragment } from "prosemirror-model";
import { MARK_ORDER, schema } from "./schema";

export interface Seg { node: PMNode; text?: string; marks: Mark[] }

/** marks that use delimiters/brackets in Markdown and so cannot start or end with a space */
export const TRIMMABLE = new Set(["strong", "em", "strike", "sup", "sub", "underline", "smallcaps", "span", "link"]);
const WS = /^[ \t\n]+$/;                     // ASCII only: pandoc treats NBSP as a normal character
const rank = (m: Mark) => MARK_ORDER.indexOf(m.type.name);

export const stackMarks = (ms: readonly Mark[]) => ms.filter(m => m.type.name !== "code");
const isWs = (s: Seg) => s.text !== undefined && WS.test(s.text);

function split(nodes: PMNode[]): Seg[] {
  const out: Seg[] = [];
  for (const n of nodes) {
    const marks = [...n.marks];
    if (!n.isText || marks.some(m => m.type.name === "code")) { out.push({ node: n, text: n.isText ? n.text : undefined, marks }); continue; }
    const m = n.text!.match(/^([ \t\n]*)([\s\S]*?)([ \t\n]*)$/)!;
    for (const part of [m[1], m[2], m[3]]) if (part) out.push({ node: n, text: part, marks });
  }
  return out;
}

/** how many consecutive segments starting at i carry mark m */
function runLength(segs: Seg[], i: number, m: Mark): number {
  let k = i;
  while (k < segs.length && m.isInSet(segs[k].marks)) k++;
  return k - i;
}

/** order in which the marks of segs[i] that are not yet open get opened (outermost first) */
export function openOrder(segs: Seg[], i: number, toOpen: Mark[]): Mark[] {
  return [...toOpen].sort((a, b) => {
    const la = runLength(segs, i, a), lb = runLength(segs, i, b);
    if (la !== lb) return lb - la;               // the mark that lasts longest is outermost
    return rank(a) - rank(b);
  });
}

/** simulate the delimiter stack. Calls visit(i, closeCount, opened) for every segment. */
export function walkStack(segs: Seg[], visit: (i: number, closed: Mark[], opened: Mark[]) => void): Mark[] {
  const active: Mark[] = [];
  for (let i = 0; i < segs.length; i++) {
    const want = stackMarks(segs[i].marks);
    let keep = 0;
    while (keep < active.length && active[keep].isInSet(want)) keep++;
    const closed = active.splice(keep).reverse();
    const opened = openOrder(segs, i, want.filter(m => !m.isInSet(active)));
    active.push(...opened);
    visit(i, closed, opened);
  }
  return active;              // still open at the end, outermost first
}

export function normalizeSegments(nodes: PMNode[]): Seg[] {
  const segs = split(nodes);
  for (let guard = 0; guard < 50; guard++) {
    let changed = false;
    // (1) whitespace keeps a delimiter mark only if the text on both sides has it too
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (!isWs(s)) continue;
      const prev = segs[i - 1], next = segs[i + 1];
      const keep = s.marks.filter(m => !TRIMMABLE.has(m.type.name) || (!!prev && m.isInSet(prev.marks) && !!next && m.isInSet(next.marks)));
      if (keep.length !== s.marks.length) { s.marks = keep; changed = true; }
    }
    // (2) whitespace must not come right after an opening delimiter: drop marks that would be (re)opened on it
    walkStack(segs, (i, _closed, opened) => {
      const s = segs[i];
      if (!isWs(s)) return;
      const drop = opened.filter(m => TRIMMABLE.has(m.type.name));
      if (drop.length) { s.marks = s.marks.filter(m => !m.isInSet(drop)); changed = true; }
    });
    if (!changed) break;
  }
  return segs;
}

/** rebuild inline nodes from segments (adjacent equal text merges automatically) */
export function segsToNodes(segs: Seg[]): PMNode[] {
  const out: PMNode[] = [];
  for (const s of segs) out.push(s.text !== undefined ? schema.text(s.text, s.marks) : s.node.mark(s.marks));
  return Fragment.fromArray(out).content as PMNode[];
}

const fragNodes = (f: Fragment) => { const a: PMNode[] = []; f.forEach(n => a.push(n)); return a; };

/** the canonical inline content for a paragraph/heading: normalised marks, no trailing hard breaks */
export function canonicalInline(nodes: PMNode[] | Fragment): PMNode[] {
  const ns = nodes instanceof Fragment ? fragNodes(nodes) : nodes;
  // trailing hard breaks and leading/trailing ASCII spaces of a paragraph are not representable
  const segs = normalizeSegments(ns);
  const isBr = (s: Seg) => s.node.type.name === "hard_break";
  while (segs.length && (isWs(segs[segs.length - 1]) || isBr(segs[segs.length - 1]))) segs.pop();
  while (segs.length && isWs(segs[0])) segs.shift();
  // collapse runs of spaces (Markdown reads them as one)
  for (const s of segs) if (s.text !== undefined && !s.marks.some(m => m.type.name === "code")) s.text = s.text.replace(/[ \t\n]+/g, " ");
  return segsToNodes(segs);
}
