// Section numbers (as pandoc --number-sections --number-offset=-1 computes them over the whole book)
// and page numbers (from the last background pagination), shown as decorations on headings.
import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import { IdTracker } from "../core/ids";
import { uidOf } from "./uids";

export interface HeadingInfo { level: number; text: string; number: string | null; id: string; uid: string; pos: number }

export const isUnnumbered = (n: PMNode) => (n.attrs.classes as string[]).some(c => c === "unnumbered" || c === "-");

/** headings of a document with their section numbers. h1Before = numbered chapters (h1) before this file. */
export function headings(doc: PMNode, h1Before: number): HeadingInfo[] {
  const out: HeadingInfo[] = [];
  const counters = [h1Before - 1, 0, 0, 0, 0, 0];
  const ids = new IdTracker();
  doc.descendants((n, pos) => {
    if (n.type.name !== "heading") return n.type.name !== "region" && n.type.name !== "code_block";
    const level = n.attrs.level as number;
    const text = n.textContent;
    const id = ids.resolve(n.attrs.id, text).id;
    let number: string | null = null;
    if (!isUnnumbered(n)) {
      counters[level - 1]++;
      for (let i = level; i < 6; i++) counters[i] = 0;
      number = counters.slice(0, level).join(".");
    }
    out.push({ level, text, number, id, uid: uidOf(n), pos });
    return false;
  });
  return out;
}

export const countChapters = (doc: PMNode) => {
  let n = 0;
  doc.forEach(c => { if (c.type.name === "heading" && c.attrs.level === 1 && !isUnnumbered(c)) n++; });
  return n;
};

interface NumState { h1Before: number; pages: Record<string, number>; deco: DecorationSet }
export const numberingKey = new PluginKey<NumState>("numbering");

function build(doc: PMNode, h1Before: number, pages: Record<string, number>): DecorationSet {
  const decos: Decoration[] = [];
  for (const h of headings(doc, h1Before)) {
    if (h.number !== null) {
      decos.push(Decoration.widget(h.pos + 1, () => {
        const s = document.createElement("span");
        s.className = "header-section-number";
        s.textContent = h.number!;
        s.contentEditable = "false";
        return s;
      }, { side: -1, key: "n" + h.number, ignoreSelection: true }));
      const p = pages[h.number];
      if (p !== undefined) {
        decos.push(Decoration.widget(h.pos + 1, () => {
          const s = document.createElement("span");
          s.className = "page-badge";
          s.textContent = "p. " + p;
          s.title = `Page ${p} in the last pagination`;
          s.contentEditable = "false";
          return s;
        }, { side: -2, key: `p${h.number}:${p}`, ignoreSelection: true }));
      }
    }
  }
  return DecorationSet.create(doc, decos);
}

export function numberingPlugin(h1Before: number, pages: Record<string, number>) {
  return new Plugin<NumState>({
    key: numberingKey,
    state: {
      init: (_, state) => ({ h1Before, pages, deco: build(state.doc, h1Before, pages) }),
      apply(tr, old, _o, state) {
        const meta = tr.getMeta(numberingKey) as Partial<NumState> | undefined;
        if (!tr.docChanged && !meta) return old;
        const next = { ...old, ...(meta || {}) };
        return { ...next, deco: build(state.doc, next.h1Before, next.pages) };
      },
    },
    props: { decorations: s => numberingKey.getState(s)!.deco },
  });
}

export const setNumbering = (state: EditorState, meta: Partial<Pick<NumState, "h1Before" | "pages">>) =>
  state.tr.setMeta(numberingKey, meta);
