// Syntax colours in code blocks, exactly as in the book: pandoc (the same highlighter as build.py) marks the
// tokens of each code block (<span class="kw">, "st", "co", ...) and these become inline decorations, so the
// course's book.css colours them (pre code span.kw ...). Results are cached per language + text; while a
// block is being re-highlighted after an edit, its old colours move along with the text.
// C# blocks also get their type names coloured (GameObject, Vector3...; pandoc misses them), with the same rule
// as build.py (csTypes.ts) and the course's syntaxhighlighting.yaml.
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import { ctx } from "./nodeviews";
import { isCSharp, csIsCall, csMemberNames, csTypeRanges, csKeywordRanges, csConfigFrom, emptyCsConfig, type CsConfig } from "./csTypes";
import { parse as parseYaml } from "yaml";
import { host } from "../bridge";

type Tok = [from: number, to: number, cls: string];
const cache = new Map<string, Tok[]>();          // lang \0 text -> tokens (offsets in the text)
const pending = new Set<string>();
const keyOf = (n: PMNode) => n.attrs.lang + "\0" + n.textContent;
const MAX_CACHE = 3000;

export const highlightKey = new PluginKey<DecorationSet>("highlight");

let csConfig: CsConfig = emptyCsConfig();
/** read the course's syntaxhighlighting.yaml (none: only the general rule); call before opening files */
export async function loadHighlightConfig() {
  let text: string;
  try { text = await host.readFile("syntaxhighlighting.yaml"); } catch { csConfig = emptyCsConfig(); return; }
  try { csConfig = csConfigFrom(parseYaml(text)); }
  catch (e: any) { csConfig = emptyCsConfig(); throw new Error(`syntaxhighlighting.yaml could not be read: ${e.message || e}`); }
}

function blocks(doc: PMNode) {
  const out: { pos: number; node: PMNode }[] = [];
  doc.descendants((n, pos) => {
    if (n.type.name === "code_block") { if (n.attrs.lang && n.textContent) out.push({ pos, node: n }); return false; }
    return true;
  });
  return out;
}

function build(doc: PMNode, old: DecorationSet): DecorationSet {
  const decos: Decoration[] = [];
  const all = blocks(doc);
  // like the book: a name declared as a field/property anywhere in the file's C# is a member (Model.Id)
  const csBlocks = all.filter(b => isCSharp(b.node.attrs.lang));
  const members = csBlocks.length ? csMemberNames(csBlocks.map(b => b.node.textContent).join("\n")) : new Set<string>();
  for (const { pos, node } of all) {
    const toks = cache.get(keyOf(node));
    if (!toks) { decos.push(...old.find(pos + 1, pos + node.nodeSize - 1)); continue; }   // keep the old colours until the new ones arrive
    const cs = isCSharp(node.attrs.lang), text = node.textContent;
    for (const [a, b, cls] of toks) {
      if (cs && cls === "fu" && !csIsCall(text, b)) continue;            // a property, not a method (as in build.py)
      decos.push(Decoration.inline(pos + 1 + a, pos + 1 + b, { class: cls }));
    }
    if (cs && toks.length) {                                           // not when pandoc did not colour it
      const free = (a: number, b: number) => !toks.some(([x, y]) => x < b && a < y);
      for (const [a, b] of csTypeRanges(text, free, members, csConfig)) decos.push(Decoration.inline(pos + 1 + a, pos + 1 + b, { class: "dt" }));
      for (const [a, b] of csKeywordRanges(text, free, csConfig)) decos.push(Decoration.inline(pos + 1 + a, pos + 1 + b, { class: "kw" }));
    }
  }
  return DecorationSet.create(doc, decos);
}

/** tokens from pandoc's HTML for one code block; null when its text does not match */
function tokensOf(code: Element, text: string): Tok[] | null {
  const toks: Tok[] = [];
  let off = 0;
  const walk = (n: Node, cls: string) => {
    if (n.nodeType === 3) {
      const t = n.textContent || "";
      if (cls && t) toks.push([off, off + t.length, cls]);
      off += t.length;
      return;
    }
    if (n.nodeType !== 1) return;
    const e = n as Element;
    if (e.tagName === "A") return;                                     // line anchors: no text
    const c = e.tagName === "SPAN" && /^[a-z]{2}$/.test(e.className) ? e.className : cls;
    for (const k of e.childNodes) walk(k, c);
  };
  for (const k of code.childNodes) walk(k, "");
  const got = code.textContent || "";                               // pandoc drops trailing blank lines
  return text.startsWith(got) && /^\n*$/.test(text.slice(got.length)) ? toks : null;
}

async function highlight(nodes: PMNode[]) {
  const todo = nodes.filter(n => !cache.has(keyOf(n)) && !pending.has(keyOf(n)));
  if (!todo.length) return false;
  for (const n of todo) pending.add(keyOf(n));
  try {
    // one pandoc call for all of them: every block in its own fenced div, found back by id
    const md = todo.map((n, i) => {
      const fence = "`".repeat(Math.max(3, ...[...n.textContent.matchAll(/`+/g)].map(m => m[0].length + 1)));
      return `::: {#hl${i}}\n${fence}${n.attrs.lang}\n${n.textContent}\n${fence}\n:::\n`;
    }).join("\n");
    const html = await ctx.render(md);
    const dom = new DOMParser().parseFromString(html, "text/html");
    todo.forEach((n, i) => {
      const code = dom.querySelector(`#hl${i} code`);
      const toks = code ? tokensOf(code, n.textContent) : null;
      cache.set(keyOf(n), toks || []);                                 // [] = no colours (unknown language...)
    });
    if (cache.size > MAX_CACHE) for (const k of [...cache.keys()].slice(0, cache.size - MAX_CACHE)) cache.delete(k);
    return true;
  } catch { return false; }
  finally { for (const n of todo) pending.delete(keyOf(n)); }
}

export function highlightPlugin() {
  return new Plugin<DecorationSet>({
    key: highlightKey,
    state: {
      init: (_, state) => build(state.doc, DecorationSet.empty),
      apply: (tr, old, _o, state) => {
        if (tr.docChanged) return build(state.doc, old.map(tr.mapping, state.doc));
        return tr.getMeta(highlightKey) ? build(state.doc, old) : old;
      },
    },
    props: { decorations: s => highlightKey.getState(s) },
    view(view: EditorView) {
      let timer = 0, alive = true;
      const run = (delay: number, redraw = false) => {
        clearTimeout(timer);
        timer = window.setTimeout(async () => {
          if (!alive) return;
          const missing = blocks(view.state.doc).map(b => b.node).filter(n => !cache.has(keyOf(n)));
          const got = missing.length ? await highlight(missing) : false;
          // redraw: when this file is shown, blocks may have been coloured meanwhile (same code in another file)
          if ((got || redraw) && alive) view.dispatch(view.state.tr.setMeta(highlightKey, true).setMeta("addToHistory", false));
        }, delay);
      };
      run(0, true);
      return {
        update: (v, prev) => { if (v.state.doc !== prev.doc) run(350); },
        destroy: () => { alive = false; clearTimeout(timer); },
      };
    },
  });
}
