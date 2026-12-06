// Stable heading ids: every heading carries {uid="k3f9a2"}, a random id that survives renaming the
// heading. status.yaml (review status) refers to headings by it; later, links between exercises and theory will too.
import { Plugin, type EditorState, type Transaction } from "prosemirror-state";
import { Mapping } from "prosemirror-transform";
import type { Node as PMNode } from "prosemirror-model";

export const uidOf = (n: PMNode): string => ((n.attrs.kv as [string, string][]) || []).find(([k]) => k === "uid")?.[1] || "";

const withUid = (n: PMNode, uid: string) => ({
  ...n.attrs,
  kv: [...((n.attrs.kv as [string, string][]) || []).filter(([k]) => k !== "uid"), ["uid", uid]],
});

export function newUid(taken: (u: string) => boolean): string {
  for (;;) {
    const u = Math.random().toString(36).slice(2, 8);
    if (u.length === 6 && /^[a-z]/.test(u) && !taken(u)) return u;
  }
}

/** uids of the headings in a document, in order */
export function docUids(doc: PMNode): string[] {
  const out: string[] = [];
  doc.descendants(n => {
    if (n.type.name === "heading") { const u = uidOf(n); if (u) out.push(u); return false; }
    return n.type.name !== "code_block";
  });
  return out;
}

export function missingUids(doc: PMNode): number {
  let k = 0;
  doc.descendants(n => {
    if (n.type.name === "heading") { if (!uidOf(n)) k++; return false; }
    return n.type.name !== "code_block";
  });
  return k;
}

/**
 * Give headings without a uid a new one, and a fresh one to a heading whose uid is already used:
 * elsewhere in this document by a heading that was there before (keptPos), or in another file (taken).
 */
export function assignUids(state: EditorState, taken: (u: string) => boolean, keptPos?: Set<number>): Transaction | null {
  const hs: { pos: number; node: PMNode; uid: string }[] = [];
  state.doc.descendants((n, pos) => {
    if (n.type.name === "heading") { hs.push({ pos, node: n, uid: uidOf(n) }); return false; }
    return n.type.name !== "code_block";
  });
  const seen = new Set<string>();
  // headings that were already there keep their uid; collect those first
  for (const h of hs) if (h.uid && (!keptPos || keptPos.has(h.pos))) seen.add(h.uid);
  const used = (u: string) => seen.has(u) || taken(u);
  let tr: Transaction | null = null;
  for (const h of hs) {
    const kept = h.uid && (!keptPos || keptPos.has(h.pos));
    if (kept) continue;
    if (h.uid && !used(h.uid)) { seen.add(h.uid); continue; }
    const u = newUid(used);
    seen.add(u);
    tr = tr || state.tr;
    tr.setNodeMarkup(h.pos, undefined, withUid(h.node, u));
  }
  return tr;
}

/** assigns uids to new headings while you edit; `taken` says whether another file uses a uid */
export function uidPlugin(taken: (u: string) => boolean) {
  return new Plugin({
    appendTransaction(trs, oldState, newState) {
      if (!trs.some(t => t.docChanged) || trs.some(t => t.getMeta("uids"))) return null;
      // headings of the old document that are still there, with the same uid
      const mapping = new Mapping();
      for (const t of trs) mapping.appendMapping(t.mapping);
      const kept = new Set<number>();
      oldState.doc.descendants((n, pos) => {
        if (n.type.name !== "heading") return n.type.name !== "code_block";
        const u = uidOf(n);
        const r = mapping.mapResult(pos, 1);
        if (u && !r.deleted) {
          const m = newState.doc.nodeAt(r.pos);
          if (m && m.type.name === "heading" && uidOf(m) === u) kept.add(r.pos);
        }
        return false;
      });
      const tr = assignUids(newState, taken, kept);
      if (tr) tr.setMeta("uids", true).setMeta("addToHistory", true);
      return tr;
    },
  });
}

/**
 * Put these uids (one per heading, in document order) into the Markdown text itself, touching only the
 * heading lines: keeps the file's own formatting, so the diff shows just the ids. Returns null when the
 * heading lines cannot be matched up (setext headings, headings in block quotes...): the caller then checks
 * or falls back to a normal save.
 */
export function insertUidsInText(md: string, uids: string[]): string | null {
  const lines = md.split("\n");
  let fence: string | null = null, k = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const f = l.match(/^ {0,3}(`{3,}|~{3,})/);
    if (f) {
      if (!fence) { fence = f[1]; continue; }
      if (f[1][0] === fence[0] && f[1].length >= fence.length && /^ {0,3}[`~]+\s*$/.test(l)) { fence = null; continue; }
    }
    if (fence) continue;
    const h = l.match(/^(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/);
    if (!h) continue;
    if (k >= uids.length) return null;
    const uid = uids[k++];
    let text = h[2] || "";
    const a = text.match(/^(.*?)[ \t]*\{([^{}]*)\}$/);
    if (a) {
      const attrs = /(^|\s)uid=("[^"]*"|\S+)/.test(a[2]) ? a[2].replace(/(^|\s)uid=("[^"]*"|\S+)/, `$1uid="${uid}"`) : (a[2].trim() + ` uid="${uid}"`).trim();
      text = `${a[1]} {${attrs}}`;
    } else text = `${text} {uid="${uid}"}`;
    lines[i] = `${h[1]} ${text}`;
  }
  return k === uids.length ? lines.join("\n") : null;
}
