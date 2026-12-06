// For every chapter: add uids as text (insertUidsInText) and check pandoc reads the result as the same
// document the editor would save. Reads only.   npx tsx test/uids-check.ts [course repo]
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { EditorState } from "prosemirror-state";
import { pandocToDoc } from "../src/core/fromPandoc";
import { assignUids, insertUidsInText, uidOf } from "../src/editor/uids";

const repo = process.argv[2] || "D:/DAE/PD4/PD4_Syllabus/repository";
const pandoc = (md: string) => JSON.parse(execFileSync("pandoc", ["-f", "markdown-implicit_figures", "-t", "json"], { input: md, encoding: "utf8", maxBuffer: 1 << 28 }));
const files = ["chapters", "exercises"].filter(d => existsSync(join(repo, d)))
  .flatMap(d => readdirSync(join(repo, d)).filter(f => /^\d\d-.*\.md$/.test(f)).map(f => join(repo, d, f)));
let bad = 0;
for (const f of files) {
  const src = readFileSync(f, "utf8").replace(/\r\n?/g, "\n");
  const doc = pandocToDoc(pandoc(src), src);
  const tr = assignUids(EditorState.create({ doc }), () => false);
  const nd = tr ? tr.doc : doc;
  const uids: string[] = [];
  nd.descendants(n => { if (n.type.name === "heading") { uids.push(uidOf(n)); return false; } return n.type.name !== "code_block"; });
  const text = insertUidsInText(src, uids);
  const ok = text !== null && pandocToDoc(pandoc(text), text).eq(nd);
  const changed = text ? text.split("\n").filter((l, i) => l !== src.split("\n")[i]).length : -1;
  console.log(`${ok ? "ok  " : "FALLBACK"} ${f.split(/[\/]/).slice(-2).join("/").padEnd(60)} headings ${uids.length}, lines changed ${changed}`);
  if (!ok) bad++;
}
console.log(bad ? `${bad} file(s) would fall back to a normal save` : "every file gets its ids as a heading-lines-only change");
