// Suggested theory for an exercise heading: the theory sections that share the most (rare) words with it.
// A section is a heading plus the text up to the next heading. TF-IDF over words, with code names
// (inline code, code blocks, CamelCase words such as NetworkVariable) and heading titles counting extra.
import type { Node as PMNode } from "prosemirror-model";
import { uidOf } from "./editor/uids";

export interface Section { uid: string; level: number; title: string; terms: Map<string, number> }

const STOP = new Set(("the and for are but not you your with this that from have has had was were will can could should would " +
  "into onto then than them they their there here what when where which while who why how all any each every both more most " +
  "other some such only own same also just very use used using make made via per its it's let lets get gets set sets new now " +
  "one two three first second next last see shown show below above following example examples step steps part chapter section " +
  "exercise exercises create created add added make sure need needs want our out about over after before again further once " +
  "these those does did doing done being been because like may might must shall same too way well yet etc " +
  "preparation prepare overview objective objectives learning optional introduction summary goal goals assignment").split(" "));

function addWords(terms: Map<string, number>, text: string, weight: number) {
  // CamelCase / dotted / generic code names, kept whole (NetworkVariable, Task<T>, OnNetworkSpawn)
  for (const m of text.matchAll(/\b[A-Z]?[a-z]+(?:[A-Z][a-z0-9]+)+\b|\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+\b/g)) {
    const t = m[0].toLowerCase();
    terms.set(t, (terms.get(t) || 0) + weight * 2);
  }
  for (const m of text.toLowerCase().matchAll(/[a-z][a-z0-9+#]{2,}/g)) {
    const t = stem(m[0]);
    if (STOP.has(t) || STOP.has(m[0])) continue;
    terms.set(t, (terms.get(t) || 0) + weight);
  }
}
const stem = (w: string) => w.length > 4 ? w.replace(/(ies)$/, "y").replace(/(es|s)$/, "").replace(/(ing|ed)$/, "") : w;

/** the sections of a document (only headings with a uid start one) */
export function sectionsOf(doc: PMNode): Section[] {
  const out: Section[] = [];
  let cur: Section | null = null;
  doc.descendants(n => {
    if (n.type.name === "heading") {
      const uid = uidOf(n);
      cur = uid ? { uid, level: n.attrs.level, title: n.textContent, terms: new Map() } : null;
      if (cur) { out.push(cur); addWords(cur.terms, n.textContent, 4); }
      return false;
    }
    if (!cur) return true;
    if (n.type.name === "code_block") { addWords(cur.terms, n.textContent, 0.5); return false; }
    if (n.isText) {
      const code = n.marks.some(m => m.type.name === "code");
      addWords(cur.terms, n.text || "", code ? 2 : 1);
    }
    return true;
  });
  return out;
}

export interface Index { sections: Section[]; idf: Map<string, number>; vec: Map<string, Map<string, number>>; norm: Map<string, number> }

/** an index over the theory sections */
export function buildIndex(sections: Section[]): Index {
  const df = new Map<string, number>();
  for (const s of sections) for (const t of s.terms.keys()) df.set(t, (df.get(t) || 0) + 1);
  const N = sections.length || 1;
  const idf = new Map<string, number>();
  for (const [t, d] of df) idf.set(t, Math.log(1 + N / d));
  const vec = new Map<string, Map<string, number>>(), norm = new Map<string, number>();
  for (const s of sections) {
    const v = weigh(s.terms, idf);
    vec.set(s.uid, v);
    norm.set(s.uid, Math.sqrt([...v.values()].reduce((a, x) => a + x * x, 0)) || 1);
  }
  return { sections, idf, vec, norm };
}

function weigh(terms: Map<string, number>, idf: Map<string, number>) {
  const v = new Map<string, number>();
  for (const [t, f] of terms) { const w = idf.get(t); if (w) v.set(t, (1 + Math.log(f)) * w); }
  return v;
}

/** best matching theory sections for an exercise section: [uid, score 0..1, shared words] */
export function suggest(ix: Index, ex: Section, skip: Set<string>, max = 6): { uid: string; score: number; words: string[] }[] {
  const q = weigh(ex.terms, ix.idf);
  const qn = Math.sqrt([...q.values()].reduce((a, x) => a + x * x, 0)) || 1;
  const res: { uid: string; score: number; words: string[] }[] = [];
  for (const s of ix.sections) {
    if (skip.has(s.uid)) continue;
    const v = ix.vec.get(s.uid)!;
    let dot = 0;
    const shared: [string, number][] = [];
    for (const [t, w] of q) { const x = v.get(t); if (x) { dot += w * x; shared.push([t, w * x]); } }
    if (!dot) continue;
    res.push({ uid: s.uid, score: dot / (qn * ix.norm.get(s.uid)!), words: shared.sort((a, b) => b[1] - a[1]).slice(0, 4).map(x => x[0]) });
  }
  return res.sort((a, b) => b.score - a.score).filter(r => r.score >= 0.08).slice(0, max);
}
