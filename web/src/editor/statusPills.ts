// Review-status pill in the right page margin of every heading that has a uid (status.yaml).
import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import { uidOf } from "./uids";
import { statusOf, inkOn } from "../status";

export const statusKey = new PluginKey<DecorationSet>("status");
/** set by main.ts: open the status menu for a heading */
export const pillCtx = { open: (_uid: string, _anchor: HTMLElement) => {} };

export function pill(uid: string, cls = "status-pill"): HTMLElement {
  const st = statusOf(uid);
  const s = document.createElement("span");
  s.className = cls + " role-" + st.role;
  s.textContent = st.label;
  s.style.background = st.color;
  s.style.color = inkOn(st.color);
  s.title = "Review status: " + st.label + " (click to change)";
  s.contentEditable = "false";
  s.dataset.uid = uid;
  s.addEventListener("mousedown", e => { e.preventDefault(); e.stopPropagation(); });
  s.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); pillCtx.open(uid, s); });
  return s;
}

function build(doc: PMNode): DecorationSet {
  const decos: Decoration[] = [];
  doc.descendants((n, pos) => {
    if (n.type.name !== "heading") return n.type.name !== "code_block";
    const uid = uidOf(n);
    if (uid) {
      const st = statusOf(uid);
      decos.push(Decoration.widget(pos + 1, () => pill(uid), {
        side: -3, key: `s:${uid}:${st.id}:${st.label}:${st.color}`, ignoreSelection: true, stopEvent: () => true,
      }));
    }
    return false;
  });
  return DecorationSet.create(doc, decos);
}

export function statusPlugin() {
  return new Plugin<DecorationSet>({
    key: statusKey,
    state: {
      init: (_, state) => build(state.doc),
      apply: (tr, old, _o, state) => (tr.docChanged || tr.getMeta(statusKey) ? build(state.doc) : old),
    },
    props: { decorations: s => statusKey.getState(s) },
  });
}

/** redraw the pills after status.yaml changed */
export const refreshStatus = (state: EditorState) => state.tr.setMeta(statusKey, true).setMeta("addToHistory", false);
