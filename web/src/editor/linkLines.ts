// A small line under each heading (editor only, not in the book) with its links between exercises and theory:
//   exercises: "Theory: 3.4 NetworkObject · 3.5 Ownership  ✎"  or, for a gap, "No theory linked yet · + link theory"
//   syllabus:  "Practised in: Ex 2.3 Spawning players"
import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import { uidOf } from "./uids";
import { linksOf, usedBy, coverage, gapIndexes, type Coverage } from "../links";

export const linkKey = new PluginKey<DecorationSet>("links");
/** set by main.ts */
export const linkCtx = {
  label: (_uid: string): string | null => null,          // "3.4 NetworkObject", "Ex 2.3 Spawning players"
  goto: (_uid: string) => {},
  edit: (_uid: string) => {},
};

const el = (tag: string, cls: string, text = "") => { const e = document.createElement(tag); e.className = cls; e.textContent = text; return e; };
function chip(uid: string) {
  const c = el("button", "lk-chip", linkCtx.label(uid) || "(deleted heading)");
  c.title = "Go to this heading";
  c.onclick = () => linkCtx.goto(uid);
  return c;
}
function editBtn(uid: string, text: string, title: string) {
  const b = el("button", "lk-edit", text);
  b.title = title;
  b.onclick = () => linkCtx.edit(uid);
  return b;
}

function exerciseLine(uid: string, cov: Coverage, gap: boolean): HTMLElement {
  const d = el("div", "link-line ex");
  const l = linksOf(uid);
  if (l && l.length) {
    d.append(el("span", "lk-label", "Theory"));
    for (const t of l) d.append(chip(t));
    d.append(editBtn(uid, "✎", "Change the linked theory"));
  } else if (cov === "none-needed") {
    d.classList.add("quiet");
    d.append(el("span", "lk-label", "No theory needed"), editBtn(uid, "✎", "Link theory after all"));
  } else if (gap) {
    d.classList.add("gap");
    d.append(el("span", "lk-label", "No theory linked yet"), editBtn(uid, "+ link theory", "Link this exercise part to the syllabus headings it practises"));
  } else {
    d.classList.add("quiet");
    const why = cov === "inherited" ? "covered by the heading above" : cov === "children" ? "covered by its subheadings" : cov === "ignored" ? "ignored" : "";
    d.append(el("span", "lk-label", why), editBtn(uid, "+ link theory", "Link this exercise part to the syllabus headings it practises"));
  }
  return d;
}

function theoryLine(uids: string[]): HTMLElement {
  const d = el("div", "link-line th");
  d.append(el("span", "lk-label", "Practised in"));
  for (const u of uids) d.append(chip(u));
  return d;
}

function build(doc: PMNode, book: "syllabus" | "exercises"): DecorationSet {
  const hs: { pos: number; end: number; level: number; uid: string }[] = [];
  doc.descendants((n, pos) => {
    if (n.type.name === "heading") { hs.push({ pos, end: pos + n.nodeSize, level: n.attrs.level, uid: uidOf(n) }); return false; }
    return n.type.name !== "code_block";
  });
  const decos: Decoration[] = [];
  const add = (h: { end: number }, key: string, dom: () => HTMLElement) =>
    decos.push(Decoration.widget(h.end, () => { const d = dom(); d.contentEditable = "false"; return d; }, { side: -1, key, ignoreSelection: true, stopEvent: () => true }));
  if (book === "exercises") {
    const cov = coverage(hs);
    const gaps = new Set(gapIndexes(hs, cov));
    hs.forEach((h, i) => {
      if (!h.uid) return;
      const l = linksOf(h.uid);
      const sig = [cov[i], gaps.has(i), ...(l || []).map(u => u + ":" + linkCtx.label(u))].join("|");
      add(h, `lk:${h.uid}:${sig}`, () => exerciseLine(h.uid, cov[i], gaps.has(i)));
    });
  } else {
    for (const h of hs) {
      if (!h.uid) continue;
      const u = usedBy(h.uid);
      if (u.length) add(h, `lt:${h.uid}:${u.map(x => x + ":" + linkCtx.label(x)).join("|")}`, () => theoryLine(u));
    }
  }
  return DecorationSet.create(doc, decos);
}

export function linkPlugin(book: "syllabus" | "exercises") {
  return new Plugin<DecorationSet>({
    key: linkKey,
    state: {
      init: (_, state) => build(state.doc, book),
      apply: (tr, old, _o, state) => (tr.docChanged || tr.getMeta(linkKey) ? build(state.doc, book) : old),
    },
    props: { decorations: s => linkKey.getState(s) },
  });
}

/** redraw after links.yaml (or heading numbers elsewhere) changed */
export const refreshLinks = (state: EditorState) => state.tr.setMeta(linkKey, true).setMeta("addToHistory", false);
