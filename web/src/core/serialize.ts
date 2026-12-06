// ProseMirror document  ->  pandoc Markdown, in the style of pandoc's own writer (--wrap=none):
// "-   " bullets, "1.  " numbers, ```lang fences, ::: divs, {#id .class key="val"} attributes.
// Correctness is checked by test/roundtrip.ts: Markdown -> pandoc -> editor -> Markdown -> pandoc -> editor
// must give the identical editor document for every chapter.
import { Node as PMNode, Mark, Fragment } from "prosemirror-model";
import { type PAttr } from "./schema";
import { type Seg, normalizeSegments, canonicalInline, walkStack, stackMarks } from "./inline";

// ------------------------------------------------------------------ attributes
const quoteVal = (v: string) => '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';

export function attrString(a: Partial<PAttr>, extraClasses: string[] = []): string {
  const parts: string[] = [];
  if (a.id) parts.push("#" + a.id);
  for (const c of [...extraClasses, ...(a.classes || [])]) parts.push("." + c);
  for (const [k, v] of a.kv || []) parts.push(`${k}=${quoteVal(v)}`);
  return parts.length ? "{" + parts.join(" ") + "}" : "";
}
const hasAttr = (a: Partial<PAttr>) => !!(a.id || a.classes?.length || a.kv?.length);

// ------------------------------------------------------------------ text escaping
const ENTITY = /&(#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/;
const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

/** escape a run of literal text so pandoc reads it back as exactly these characters.
 *  straight: indices of curly quotes that may be written as plain " or ' (pandoc's smart
 *  punctuation turns them curly again, see smartQuoteIndices) */
export function escapeText(s: string, lineStart: boolean, straight?: Set<number>, offset = 0): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i], prev = s[i - 1], next = s[i + 1];
    if (straight?.has(offset + i)) { out += c === "’" ? "'" : '"'; continue; }
    switch (c) {
      case "\\": case "`": case "*": case "[": case "]": case "<": case ">":
      case "$": case "^": case "~": case "{": case '"': case "'": case "#":
        // # only matters at line start, > only at line start, but escaping them everywhere is
        // harmless; keep # and > readable mid-line
        if ((c === "#" || c === ">") && !(lineStart && i === 0)) { out += c; break; }
        out += "\\" + c; break;
      case "_":
        // intraword underscores are literal (snake_case stays readable)
        out += isWordChar(prev) && isWordChar(next) ? c : "\\_"; break;
      case "@":
        out += !isWordChar(prev) && next && /[\p{L}\p{N}_]/u.test(next) ? "\\@" : c; break;
      case "&":
        out += ENTITY.test(s.slice(i)) && s.slice(i).search(ENTITY) === 0 ? "\\&" : c; break;
      case "-":
        // smart punctuation: -- and --- would become dashes
        out += prev === "-" ? "\\-" : c; break;
      case ".":
        out += prev === "." && s[i - 2] === "." ? "\\." : c; break;
      default:
        out += c;
    }
  }
  if (lineStart) out = escapeLineStart(out);
  return out;
}

/** Positions (in the paragraph's plain text) of curly quotes that pandoc's smart punctuation would
 *  produce from plain ones: apostrophes inside words, and matched “...” pairs. */
export function smartQuoteIndices(text: string): Set<number> {
  const out = new Set<number>();
  const alnum = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  const space = (c: string | undefined) => c === undefined || /\s/.test(c);
  const open: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i], prev = text[i - 1], next = text[i + 1];
    if (c === "’" && alnum(prev) && alnum(next)) out.add(i);
    else if (c === "“" && !alnum(prev) && !space(next) && next !== "”") open.push(i);
    else if (c === "”" && !space(prev) && !alnum(next) && open.length) {
      const o = open.pop()!;
      if (open.length === 0) { out.add(o); out.add(i); }      // only outermost pairs
    }
  }
  return out;
}

/** things that would start a block when they begin a line */
function escapeLineStart(s: string): string {
  let m: RegExpMatchArray | null;
  if (/^[-+*=|%:](\s|$)/.test(s) || /^[-=]+\s*$/.test(s) || /^[|%]/.test(s)) return "\\" + s;
  if (/^:::/.test(s)) return "\\" + s;
  // ordered-list markers: 12. 12) a. A) iv. (1) #.
  if ((m = s.match(/^(\d+|[a-zA-Z]|[ivxlcdmIVXLCDM]+|#)([.)])(\s|$)/))) return m[1] + "\\" + m[2] + s.slice(m[1].length + 1);
  if ((m = s.match(/^\((\d+|[a-zA-Z]|[ivxlcdmIVXLCDM]+)\)(\s|$)/))) return "\\" + s;
  return s;
}

// ------------------------------------------------------------------ inline content
const DELIM: Record<string, [string, string]> = {
  strong: ["**", "**"], em: ["*", "*"], strike: ["~~", "~~"], sup: ["^", "^"], sub: ["~", "~"],
};

function codeSpan(text: string, a: PAttr): string {
  const runs = text.match(/`+/g) || [];
  const n = runs.reduce((mx, r) => Math.max(mx, r.length), 0) + 1;
  const fence = "`".repeat(n);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return fence + pad + text + pad + fence + attrString(a);
}

function linkDest(href: string, title: string): string {
  const d = /[\s<>]/.test(href) || unbalanced(href) ? "<" + href.replace(/>/g, "\\>") + ">" : href;
  return "(" + d + (title ? " " + quoteVal(title) : "") + ")";
}
function unbalanced(s: string) {
  let d = 0;
  for (const c of s) { if (c === "(") d++; else if (c === ")" && --d < 0) return true; }
  return d !== 0;
}

function openMark(m: Mark): string {
  const n = m.type.name;
  if (DELIM[n]) return DELIM[n][0];
  return "[";   // link, span, underline, smallcaps
}
function closeMark(m: Mark): string {
  const n = m.type.name;
  if (DELIM[n]) return DELIM[n][1];
  if (n === "link") {
    const a = m.attrs as any;
    return "]" + linkDest(a.href, a.title) + attrString(a);
  }
  if (n === "underline") return "]{.underline}";
  if (n === "smallcaps") return "]{.smallcaps}";
  if (n === "span") return "]" + (hasAttr(m.attrs as PAttr) ? attrString(m.attrs as PAttr) : "{}");
  return "";
}

/** is this link an autolink <https://...> ? (single plain text run equal to the target) */
function autolinkText(link: Mark, run: Seg[], _opened: number): string | null {
  const a = link.attrs as any;
  const cls: string[] = a.classes;
  if (run.length !== 1 || run[0].text === undefined || run[0].marks.length !== 1) return null;
  if (a.id || a.kv.length || a.title) return null;
  if (cls.length === 1 && cls[0] === "uri" && run[0].text === a.href) return a.href;
  if (cls.length === 1 && cls[0] === "email" && "mailto:" + run[0].text === a.href) return run[0].text;
  return null;
}

export function serializeInline(frag: Fragment, opts: { heading?: boolean } = {}): string {
  const segs = normalizeSegments(canonicalInline(frag));
  let out = "";
  let lineStart = true;
  let skipUntil = -1;
  const autolinked = new Set<Mark>();
  const emit = (s: string) => { out += s; if (s) lineStart = false; };
  // the paragraph as plain text, to find quotes that can be written as plain ASCII quotes
  const starts: number[] = [];
  let plain = "";
  for (const s of segs) { starts.push(plain.length); plain += s.text ?? (s.node.type.name === "hard_break" ? "\n" : "￼"); }
  const straight = smartQuoteIndices(plain);

  const stillOpen = walkStack(segs, (i, closed, opened) => {
    for (const m of closed) if (!autolinked.has(m)) emit(closeMark(m));
    if (i <= skipUntil) return;
    for (let j = 0; j < opened.length; j++) {
      const m = opened[j];
      if (m.type.name === "link" && j === opened.length - 1) {
        let k = i; const run: Seg[] = [];
        while (k < segs.length && m.isInSet(segs[k].marks)) run.push(segs[k++]);
        const auto = autolinkText(m, run, opened.length);
        if (auto !== null) { emit("<" + auto + ">"); autolinked.add(m); skipUntil = k - 1; return; }
      }
      emit(openMark(m));
    }
    const s = segs[i], n = s.node;
    if (s.text !== undefined) {
      const code = s.marks.find(m => m.type.name === "code");
      if (code) emit(codeSpan(s.text, code.attrs as PAttr));
      else {
        let t = escapeText(s.text, lineStart, straight, starts[i]);
        if (opts.heading) t = t.replace(/(^|[^\\])#/g, "$1\\#");
        emit(t);
      }
    } else if (n.type.name === "hard_break") {
      if (opts.heading) emit(" ");
      else { out += "\\\n"; lineStart = true; }
    } else if (n.type.name === "image") {
      const a = n.attrs as any;
      emit("![" + escapeText(a.alt, false) + "]" + linkDest(a.src, a.title) + attrString(a));
    } else if (n.type.name === "raw_inline") {
      const a = n.attrs as any;
      emit(a.format === "html" ? a.text : codeSpan(a.text, { id: "", classes: [], kv: [] }) + `{=${a.format}}`);
    }
  });
  for (const m of stillOpen.reverse()) if (!autolinked.has(m)) out += closeMark(m);
  return out;
}

// ------------------------------------------------------------------ blocks
const indent = (s: string, pre: string, first = pre) =>
  s.split("\n").map((l, i) => (l === "" ? "" : (i === 0 ? first : pre) + l)).join("\n");

function fenceFor(text: string, ch: "`" | ":" = "`"): string {
  const re = ch === "`" ? /^`{3,}/gm : /^:{3,}/gm;
  const longest = (text.match(re) || []).reduce((mx, r) => Math.max(mx, r.length), 0);
  return ch.repeat(Math.max(3, longest + 1));
}

const ROMAN = (n: number, upper: boolean) => {
  const t: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let s = ""; for (const [v, r] of t) while (n >= v) { s += r; n -= v; }
  return upper ? s.toUpperCase() : s;
};
function orderedMarker(n: number, style: string, delim: string): string {
  let num: string;
  switch (style) {
    case "LowerAlpha": num = String.fromCharCode(96 + ((n - 1) % 26) + 1); break;
    case "UpperAlpha": num = String.fromCharCode(64 + ((n - 1) % 26) + 1); break;
    case "LowerRoman": num = ROMAN(n, false); break;
    case "UpperRoman": num = ROMAN(n, true); break;
    case "Example": return "(@)";
    default: num = String(n);
  }
  if (delim === "OneParen") return num + ")";
  if (delim === "TwoParens") return "(" + num + ")";
  return num + ".";
}

function serializeBlock(n: PMNode, divDepth: number): string {
  switch (n.type.name) {
    case "paragraph":
      return serializeInline(n.content);
    case "heading": {
      const a = n.attrs as any;
      const text = serializeInline(n.content, { heading: true });
      const at = attrString(a);
      return "#".repeat(a.level) + " " + text + (at ? " " + at : "");
    }
    case "code_block": {
      const a = n.attrs as any;
      const text = n.textContent;
      const fence = fenceFor(text);
      const simple = !a.id && !a.classes.length && !a.kv.length;
      const info = simple ? a.lang : (hasAttr(a) || a.lang ? " " + attrString({ ...a, classes: a.lang ? [a.lang, ...a.classes] : a.classes }) : "");
      return fence + info + "\n" + text + (text ? "\n" : "") + fence;
    }
    case "blockquote":
      return indent(serializeBlocks(childArray(n), divDepth), "> ").replace(/^$/gm, ">");
    case "horizontal_rule":
      return "------------------------------------------------------------------------";
    case "bullet_list":
    case "ordered_list":
      return serializeList(n, divDepth);
    case "div": {
      const a = n.attrs as any;
      const inner = serializeBlocks(childArray(n), divDepth + 1);
      const fence = fenceFor(inner, ":");
      const head = a.classes.length === 1 && !a.id && !a.kv.length ? a.classes[0] : attrString(a);
      return fence + " " + head + "\n\n" + inner + "\n" + fence;
    }
    case "raw_block": {
      const a = n.attrs as any;
      if (a.format === "html") return a.text.replace(/\n+$/, "");
      const fence = fenceFor(a.text);
      return fence + "{=" + a.format + "}\n" + a.text + (a.text.endsWith("\n") ? "" : "\n") + fence;
    }
    case "region":
      return (n.attrs.markdown as string).replace(/\n+$/, "");
    default:
      throw new Error("cannot serialise " + n.type.name);
  }
}

function serializeList(n: PMNode, divDepth: number): string {
  const tight = n.attrs.tight as boolean;
  const items: string[] = [];
  let num = n.attrs.start as number;
  n.forEach(item => {
    let marker = n.type.name === "bullet_list" ? "-" : orderedMarker(num++, n.attrs.style, n.attrs.delim);
    marker += " ";                       // compact style: "- item", "1. item"; content indented to match
    const pad = " ".repeat(marker.length);
    const parts = childArray(item).map(b => serializeBlock(b, divDepth)).filter(s => s !== "");
    // tight: the first block (a Plain) hugs the next one; everything else is separated by a blank line
    let body = "";
    parts.forEach((p, i) => {
      if (i === 0) body = p;
      else body += (tight && i === 1 ? "\n" : "\n\n") + p;
    });
    items.push(indent(body || "", pad, marker) || marker.trimEnd());
  });
  return items.join(tight ? "\n" : "\n\n");
}

const childArray = (n: PMNode) => { const a: PMNode[] = []; n.forEach(c => a.push(c)); return a; };
const isRawHtml = (n: PMNode) => n.type.name === "raw_block" && n.attrs.format === "html" && n.attrs.text !== "<!-- -->";
const isList = (n: PMNode) => n.type.name === "bullet_list" || n.type.name === "ordered_list";

export function serializeBlocks(nodes: PMNode[], divDepth = 0): string {
  const parts: string[] = [];
  let prev: PMNode | null = null;
  for (const n of nodes) {
    const s = serializeBlock(n, divDepth);
    if (s === "" && n.type.name === "paragraph") continue;   // empty paragraphs vanish
    // two lists in a row would merge into one: pandoc separates them with an empty comment
    if (prev && isList(prev) && isList(n)) parts.push("<!-- -->");
    // consecutive raw HTML lines stay together (<tr>, <td>, ... of a hand-written table)
    if (prev && isRawHtml(prev) && isRawHtml(n) && parts.length) parts[parts.length - 1] += "\n" + s;
    else parts.push(s);
    prev = n;
  }
  return parts.join("\n\n");
}

export function serializeDoc(doc: PMNode): string {
  return serializeBlocks(childArray(doc)).replace(/\s+$/, "") + "\n";
}

// ------------------------------------------------------------------ pipe tables (opaque regions)
/** pandoc Table AST -> pipe table. cellMd renders a cell's inlines as one Markdown line. */
export function pipeTable(t: any[], cellMd: (inlines: any[]) => string): string {
  const [attr, caption, colspecs, thead, tbodies, tfoot] = t;
  const ncols = colspecs.length;
  const cellText = (cell: any): string => {
    const blocks: any[] = cell[4];
    if (blocks.length === 0) return "";
    if (blocks.length > 1 || (blocks[0].t !== "Plain" && blocks[0].t !== "Para")) throw new Error("table cell with block content cannot be a pipe table");
    return cellMd(blocks[0].c).replace(/\|/g, "\\|");
  };
  const rowText = (row: any) => "|" + row[1].map((c: any) => { const t = cellText(c); return t ? " " + t + " " : " "; }).join("|") + "|";
  const headRows: any[] = thead[1];
  const bodyRows: any[] = tbodies.flatMap((b: any) => [...b[2], ...b[3]]);
  if (headRows.length > 1 || (tfoot[1] && tfoot[1].length)) throw new Error("table too complex for a pipe table");
  const header = headRows.length ? rowText(headRows[0]) : "|" + " |".repeat(ncols);

  // dash counts reproduce relative column widths (pandoc: width_i = dashes_i / total)
  const widths: (number | null)[] = colspecs.map((c: any) => (c[1].t === "ColWidth" ? c[1].c : null));
  let dashes: number[] = widths.map(() => 3);
  if (widths.every(w => w !== null)) {
    let best: number[] | null = null;
    for (let N = 3; N <= 4000 && !best; N++) {
      const d = widths.map(w => Math.round(w! * N));
      if (d.some(x => x < 1)) continue;
      const tot = d.reduce((a, b) => a + b, 0);
      if (d.every((x, i) => Math.abs(x / tot - widths[i]!) < 1e-12)) best = d;
    }
    if (best) {
      const k = Math.ceil(3 / Math.min(...best));
      dashes = best.map(x => x * k);
    }
  }
  const sep = "|" + colspecs.map((c: any, i: number) => {
    const al = c[0].t, d = "-".repeat(dashes[i]);
    return al === "AlignLeft" ? ":" + d : al === "AlignRight" ? d + ":" : al === "AlignCenter" ? ":" + d + ":" : d;
  }).join("|") + "|";
  let md = [header, sep, ...bodyRows.map(rowText)].join("\n");
  const capBlocks: any[] = caption[1];
  if (capBlocks.length) md += "\n\n: " + cellMd(capBlocks[0].c) + (attr[0] ? " " + attrString({ id: attr[0], classes: attr[1], kv: attr[2] }) : "");
  return md;
}
