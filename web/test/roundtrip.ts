// Round-trip check: for every chapter,
//   original.md --pandoc--> AST --> editor doc A --serialize--> new.md --pandoc--> AST --> editor doc B
// A and B must be identical (what you see in the editor survives a save), and new.md must be a
// fixed point (saving twice changes nothing).
//
//   npm run roundtrip -- <course repo> [--write <outdir>]
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { pandocToDoc } from "../src/core/fromPandoc";
import { serializeDoc } from "../src/core/serialize";

const repo = process.argv[2] || "D:/DAE/PD4/PD4_Syllabus/repository";
const wi = process.argv.indexOf("--write");
const outDir = wi > 0 ? process.argv[wi + 1] : null;
const only = process.argv.find(a => a.startsWith("--only="))?.slice(7);
const READER = "markdown-implicit_figures";

const pandoc = (md: string) =>
  JSON.parse(execFileSync("pandoc", ["-f", READER, "-t", "json"], { input: md, encoding: "utf8", maxBuffer: 1 << 28 }));

function firstDiff(a: any, b: any, path = ""): string | null {
  if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b)) return `${path}: ${JSON.stringify(a)?.slice(0, 300)}\n   != ${JSON.stringify(b)?.slice(0, 300)}`;
  if (a && typeof a === "object") {
    if (Array.isArray(a) && a.length !== b.length) {
      for (let i = 0; i < Math.min(a.length, b.length); i++) { const d = firstDiff(a[i], b[i], `${path}[${i}]`); if (d) return d; }
      return `${path}: length ${a.length} != ${b.length}\n   ${JSON.stringify(a[Math.min(a.length, b.length)])?.slice(0, 300)}\n   ${JSON.stringify(b[Math.min(a.length, b.length)])?.slice(0, 300)}`;
    }
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = firstDiff(a[k], b[k], `${path}.${k}`); if (d) return d; }
    return null;
  }
  return a === b ? null : `${path}: ${JSON.stringify(a)?.slice(0, 300)} != ${JSON.stringify(b)?.slice(0, 300)}`;
}

const files = [
  ...["chapters", "exercises"].filter(d => existsSync(join(repo, d)))
    .flatMap(d => readdirSync(join(repo, d)).filter(f => /^\d\d-.*\.md$/.test(f)).map(f => join(repo, d, f))),
  join(repo, "frontpage.md"),
  join(repo, "exercises", "frontpage.md"),
].filter(f => existsSync(f) && (!only || basename(f).includes(only)));

let bad = 0;
for (const f of files) {
  const t0 = Date.now();
  const src = readFileSync(f, "utf8");
  try {
    const A = pandocToDoc(pandoc(src), src);
    const md1 = serializeDoc(A);
    const B = pandocToDoc(pandoc(md1), md1);
    const md2 = serializeDoc(B);
    const d = firstDiff(A.toJSON(), B.toJSON());
    const fixed = md1 === md2;
    if (outDir) { mkdirSync(outDir, { recursive: true }); writeFileSync(join(outDir, basename(f)), md1); }
    const changed = src.split("\n").filter((l, i) => md1.split("\n")[i] !== l).length;
    console.log(`${d || !fixed ? "FAIL" : "ok  "} ${basename(f).padEnd(36)} ${Date.now() - t0}ms  lines differing from original: ${changed}`);
    if (d) {
      console.log("   " + d); bad++;
      // show the Markdown around the first differing top-level block
      const m = d.match(/^\.content(?:\[|\.)(\d+)/);
      if (m && process.argv.includes("--ctx")) {
        const k = +m[1];
        const blk = (doc: any) => serializeDoc(doc.type.schema.nodes.doc.create(null, [doc.child(Math.min(k, doc.childCount - 1))]));
        console.log("   --- A block as written:\n" + blk(A).replace(/^/gm, "   | ") + "   --- B block:\n" + blk(B).replace(/^/gm, "   | "));
      }
    }
    else if (!fixed) { console.log("   not a fixed point"); bad++; }
  } catch (e: any) {
    console.log(`ERR  ${basename(f)}: ${e.stack || e}`); bad++;
  }
}
console.log(bad ? `${bad} file(s) failed` : "all files round-trip");
process.exit(bad ? 1 : 0);
