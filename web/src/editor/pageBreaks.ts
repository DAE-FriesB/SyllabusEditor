// Page breaks of the last pagination, drawn in the text where each page of the book starts.
// build.py records every page start (.pagebreaks.json): the heading before it (uid) plus the heading, the image
// or the first letters/digits on the page. Here they are found back in the document: a break at the start of a
// block goes between blocks, one in the middle of a paragraph (or code block) breaks the line there.
// Style (bottom-right toggle): "full" = a gap between two sheets, "line" = a dashed line, "none" = only the
// page numbers next to the headings (page-badge, numbering.ts).
import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import type { PageBreak } from "../bridge";
import { uidOf } from "./uids";

export type BreakStyle = "none" | "line" | "full";
interface PBState { breaks: PageBreak[]; style: BreakStyle; deco: DecorationSet }
export const pageBreakKey = new PluginKey<PBState>("pageBreaks");

const ALNUM = /[\p{L}\p{N}]/u;

/** the letters/digits of the document (lowercase) with the position of each */
function letters(doc: PMNode) {
  const chars: string[] = [], at: number[] = [];
  doc.descendants((n, pos) => {
    if (!n.isText) return true;
    let off = 0;
    for (const c of n.text!) {
      if (ALNUM.test(c)) for (const l of c.toLowerCase()) { chars.push(l); at.push(pos + off); }
      off += c.length;
    }
    return false;
  });
  return { str: chars.join(""), at };
}

/** pos is at the start of a block's text (nothing but punctuation before it): the position before that block,
 *  lifted out of the parents it opens (a list item's first paragraph -> before the list); else null */
function blockStart(doc: PMNode, pos: number): number | null {
  const $p = doc.resolve(pos);
  if (!$p.parent.isTextblock) return null;
  if (ALNUM.test(doc.textBetween($p.start(), pos, " ", " "))) return null;
  let d = $p.depth;
  while (d > 1 && $p.index(d - 1) === 0) d--;
  return $p.before(d);
}

function widget(page: number, style: BreakStyle, inline: boolean, within = false) {
  return () => {
    const el = document.createElement(inline ? "span" : "div");
    el.className = `page-break pb-${style}${inline ? " pb-inline" : ""}`;
    el.contentEditable = "false";
    el.title = within ? `Page ${page} starts inside the block below (last pagination)` : `Page ${page} starts here (last pagination)`;
    const l = document.createElement("span");
    l.className = "pb-label";
    l.textContent = "p. " + page;
    el.append(l);
    return el;
  };
}

/** full gaps as wide as the sheet, also inside code blocks, lists and boxes (after the view drew them) */
function fitGaps(sheet: HTMLElement) {
  const gaps = sheet.querySelectorAll<HTMLElement>(".pb-full");
  if (!gaps.length) return;
  const a = sheet.getBoundingClientRect(), z = a.width / sheet.offsetWidth || 1;
  for (const el of gaps) { el.style.marginLeft = ""; el.style.width = ""; }
  const lefts = [...gaps].map(el => el.getBoundingClientRect().left);        // measure all, then write: one layout
  gaps.forEach((el, i) => { el.style.marginLeft = `${(a.left - lefts[i]) / z}px`; el.style.width = `${sheet.offsetWidth}px`; });
}

function build(doc: PMNode, breaks: PageBreak[], style: BreakStyle): DecorationSet {
  if (style === "none" || !breaks.length) return DecorationSet.empty;
  const uids = new Map<string, number>();
  const media: { pos: number; node: PMNode }[] = [];
  const opaque: { pos: number; node: PMNode }[] = [];                  // tables etc.: their text is an attribute
  doc.descendants((n, pos) => {
    if (n.type.name === "heading") { const u = uidOf(n); if (u) uids.set(u, pos); return false; }
    if (n.type.name === "region") { opaque.push({ pos, node: n }); return false; }
    if (n.type.name === "image" || (n.type.name === "div" && (n.attrs.classes as string[]).includes("diagram"))) media.push({ pos, node: n });
    return true;
  });
  let idx: ReturnType<typeof letters> | null = null;
  const decos: Decoration[] = [];
  for (const b of breaks) {
    if (b.heading) {                                                     // the page starts with this heading
      const p = uids.get(b.heading);
      if (p !== undefined) decos.push(Decoration.widget(p, widget(b.page, style, false), { side: -1, key: `${style}${b.page}h` }));
      continue;
    }
    const from = uids.get(b.after);
    if (from === undefined) continue;                                    // not in this file
    let pos: number | null = null;
    if (b.img) {                                                         // an image or (printed) diagram
      const dia = b.img.match(/diagrams\/([^/]+)\//)?.[1];
      const file = b.img.split("/").pop()!;
      const m = media.find(({ pos, node }) => pos > from && (dia
        ? node.type.name === "div" && (node.attrs.kv as [string, string][]).some(([k, v]) => k === "name" && v === dia)
        : node.type.name === "image" && String(node.attrs.src).split("/").pop() === file));
      if (m) pos = m.node.isInline ? (blockStart(doc, m.pos) ?? m.pos) : m.pos;
      if (pos !== null) decos.push(Decoration.widget(pos, widget(b.page, style, m!.node.isInline && pos === m!.pos), { side: -1, key: `${style}${b.page}i` }));
      continue;
    }
    if (!b.text) continue;
    idx ??= letters(doc);
    let start = idx.at.findIndex(p => p > from);
    if (start < 0) continue;
    let i = idx.str.indexOf(b.text, start);
    if (i < 0 && /^\d/.test(b.text)) i = idx.str.indexOf(b.text.replace(/^\d+/, ""), start);   // a section number in the book
    if (i < 0) {                                                       // inside a table: the break goes before it
      const o = opaque.find(({ pos, node }) => pos > from && String(node.attrs.markdown).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "").includes(b.text));
      if (o) decos.push(Decoration.widget(o.pos, widget(b.page, style, false, true), { side: -1, key: `${style}${b.page}r` }));
      continue;
    }
    let at = idx.at[i];
    const block = blockStart(doc, at);
    // in code: before the indentation of its line, so the line keeps its indent after the break
    const $at = doc.resolve(at);
    if ($at.parent.type.spec.code) while (at > $at.start() && /[ \t]/.test(doc.textBetween(at - 1, at))) at--;
    decos.push(Decoration.widget(block ?? at, widget(b.page, style, block === null), { side: -1, key: `${style}${b.page}${block === null ? "t" : "b"}` }));
  }
  // the file itself starts on a new page: no break above its first line
  return DecorationSet.create(doc, decos.filter(d => d.from > 0));
}

export function pageBreakPlugin(breaks: PageBreak[], style: BreakStyle) {
  return new Plugin<PBState>({
    key: pageBreakKey,
    state: {
      init: (_, state) => ({ breaks, style, deco: build(state.doc, breaks, style) }),
      apply(tr, old, _o, state) {
        const meta = tr.getMeta(pageBreakKey) as Partial<PBState> | undefined;
        if (meta) { const next = { ...old, ...meta }; return { ...next, deco: build(state.doc, next.breaks, next.style) }; }
        return tr.docChanged ? { ...old, deco: old.deco.map(tr.mapping, state.doc) } : old;   // the text moves, the break with it
      },
    },
    props: { decorations: s => pageBreakKey.getState(s)!.deco },
    view(v) {
      fitGaps(v.dom);
      // also when a gap was drawn anew (code colours arriving redraw a code block, and the gap in it)
      return { update: (v, prev) => { if (pageBreakKey.getState(v.state)!.deco !== pageBreakKey.getState(prev)?.deco || v.dom.querySelector(".pb-full:not([style])")) fitGaps(v.dom); } };
    },
  });
}

export const setPageBreaks = (state: EditorState, meta: Partial<Pick<PBState, "breaks" | "style">>) =>
  state.tr.setMeta(pageBreakKey, meta).setMeta("addToHistory", false);
