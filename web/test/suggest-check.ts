// Prints the suggested theory for the exercise headings (level <= 2). Reads only; uids are assigned in memory.
//   npx tsx test/suggest-check.ts [course repo] [--level=3]
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { EditorState } from "prosemirror-state";
import { pandocToDoc } from "../src/core/fromPandoc";
import { assignUids } from "../src/editor/uids";
import { sectionsOf, buildIndex, suggest, type Section } from "../src/suggest";

const repo = process.argv.slice(2).find(a => !a.startsWith("--")) || "D:/DAE/PD4/PD4_Syllabus/repository";
const maxLevel = +(process.argv.find(a => a.startsWith("--level="))?.slice(8) || 2);
const pandoc = (md: string) => JSON.parse(execFileSync("pandoc", ["-f", "markdown-implicit_figures", "-t", "json"], { input: md, encoding: "utf8", maxBuffer: 1 << 28 }));
const load = (dir: string) => readdirSync(join(repo, dir)).filter(f => /^\d\d-.*\.md$/.test(f)).map(f => {
  const src = readFileSync(join(repo, dir, f), "utf8");
  const doc = pandocToDoc(pandoc(src), src);
  const tr = assignUids(EditorState.create({ doc }), () => false);
  return { f, doc: tr ? tr.doc : doc };
});
const theory = load("chapters").map(c => ({ f: c.f, secs: sectionsOf(c.doc) }));
const where = new Map<string, string>();
for (const c of theory) for (const s of c.secs) where.set(s.uid, c.f.slice(0, 2) + " " + s.title);
const ix = buildIndex(theory.flatMap(c => c.secs));
for (const e of load("exercises")) {
  const secs = sectionsOf(e.doc);
  console.log("\n== " + e.f);
  secs.forEach((s, i) => {
    if (s.level > maxLevel) return;
    // the section with its subsections
    const q: Section = { ...s, terms: new Map(s.terms) };
    for (let j = i + 1; j < secs.length && secs[j].level > s.level; j++) for (const [t, w] of secs[j].terms) q.terms.set(t, (q.terms.get(t) || 0) + w * 0.5);
    const r = suggest(ix, q, new Set(), 3);
    console.log(`${"  ".repeat(s.level - 1)}${s.title.slice(0, 50)}  ->  ` + (r.map(x => `${where.get(x.uid)!.slice(0, 40)} (${x.score.toFixed(2)})`).join(" | ") || "—"));
  });
}
