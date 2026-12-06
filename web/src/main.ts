import "./styles/app.css";
import "./styles/editor.css";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { Node as PMNode } from "prosemirror-model";
import { toggleMark } from "prosemirror-commands";
import { undo, redo } from "prosemirror-history";
import { liftListItem, sinkListItem } from "prosemirror-schema-list";
import { host, on, inDesktop, type CourseInfo, type ChapterInfo, type GitStatus, type JobKind } from "./bridge";
import { schema } from "./core/schema";
import { pandocToDoc, UnsupportedError } from "./core/fromPandoc";
import { serializeDoc } from "./core/serialize";
import { plugins, markActive, blockTypeName, setParagraph, setHeading, setCode, toggleBullet, toggleOrdered, toggleDiv,
  editLink, clearFormatting, insertHr, insertTable, insertDiagram, insertNode, findAncestor } from "./editor/commands";
import { numberingPlugin, setNumbering, headings, countChapters, type HeadingInfo } from "./editor/numbering";
import { nodeViews, ctx } from "./editor/nodeviews";
import { loadBookStyles } from "./book";
import { editField, confirmBox, custom, toast } from "./ui/dialogs";
import { applyIcons, icon } from "./ui/icons";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ------------------------------------------------------------------ model
interface Chapter {
  info: ChapterInfo;
  savedText: string;               // file contents as last read/written
  savedDoc: PMNode | null;         // document that savedText loads as
  state: EditorState | null;
  mode: "visual" | "source";
  sourceText: string;              // textarea contents in source mode
  error: string;                   // why the visual editor cannot show this file
  dirty: boolean;
  numbered: boolean;               // part of the numbered book (chapters/), not the front page
  scrollTop: number;
  externalChange: boolean;
}

let course: CourseInfo;
const chapters: Chapter[] = [];
let current: Chapter | null = null;
let view: EditorView;
let pageMap: Record<string, number> = {};
let pageStamp = "";
let pagesOutdated = false;
let git: GitStatus | null = null;
const jobs = new Map<number, { kind: JobKind; log: string }>();
let shownJob = 0;
const expanded = new Set<string>();

// ------------------------------------------------------------------ loading
async function loadChapter(info: ChapterInfo, existing?: Chapter): Promise<Chapter> {
  const ch: Chapter = existing || {
    info, savedText: "", savedDoc: null, state: null, mode: "visual", sourceText: "", error: "", dirty: false,
    numbered: info.file.startsWith("chapters/"), scrollTop: 0, externalChange: false,
  };
  const text = (await host.readFile(info.file)).replace(/\r\n?/g, "\n");
  ch.savedText = text;
  ch.sourceText = text;
  ch.dirty = false;
  ch.externalChange = false;
  try {
    const doc = pandocToDoc(JSON.parse(await host.parse(text)), text);
    ch.savedDoc = doc;
    ch.state = makeState(ch, doc);
    ch.error = "";
    if (ch.mode === "source" && !existing) ch.mode = "visual";
  } catch (e: any) {
    ch.error = e instanceof UnsupportedError ? `The visual editor does not support this file yet (${e.message}); edit it as source.` : String(e.message || e);
    ch.state = null;
    ch.savedDoc = null;
    ch.mode = "source";
  }
  return ch;
}

function h1Before(ch: Chapter): number {
  let n = 0;
  for (const c of chapters) {
    if (c === ch) break;
    if (c.numbered && c.state) n += countChapters(c.state.doc);
  }
  return n;
}

function makeState(ch: Chapter, doc: PMNode): EditorState {
  return EditorState.create({
    doc,
    plugins: plugins(() => save(current), ch.numbered ? [numberingPlugin(h1Before(ch), pageMap)] : []),
  });
}

// ------------------------------------------------------------------ editor view
function createView() {
  view = new EditorView($("editor"), {
    state: EditorState.create({ doc: schema.nodes.doc.create(null, schema.nodes.paragraph.create()) }),
    nodeViews: nodeViews as any,
    dispatchTransaction(tr: Transaction) {
      const st = view.state.apply(tr);
      view.updateState(st);
      if (current) {
        current.state = st;
        if (tr.docChanged) markDirtySoon();
      }
      updateToolbar();
      if (tr.docChanged || tr.selectionSet) updatePosSoon();
    },
    handlePaste: (_v, e) => handleFiles(e.clipboardData?.files),
    handleDrop: (_v, e) => handleFiles((e as DragEvent).dataTransfer?.files),
    handleDOMEvents: {
      click: (_v, e) => {
        const a = (e.target as HTMLElement).closest("a.pd-link") as HTMLAnchorElement | null;
        if (a && (e.ctrlKey || e.metaKey)) { e.preventDefault(); followLink(a.getAttribute("href") || ""); return true; }
        return false;
      },
    },
  });
}

let dirtyTimer = 0;
function markDirtySoon() {
  clearTimeout(dirtyTimer);
  dirtyTimer = window.setTimeout(() => {
    if (!current?.state) return;
    const d = !current.savedDoc || !current.state.doc.eq(current.savedDoc);
    if (d !== current.dirty) { current.dirty = d; renderOutline(); updateTitle(); }
    else if (d) renderOutlineSoon();
    else renderOutlineSoon();
  }, 250);
}

async function openChapter(ch: Chapter, focusPos?: number) {
  if (current === ch && focusPos === undefined) return;
  if (current) {
    current.scrollTop = $("scroller").scrollTop;
    if (current.mode === "source") current.sourceText = $<HTMLTextAreaElement>("source").value;
  }
  current = ch;
  ctx.fileDir = ch.info.file.includes("/") ? ch.info.file.slice(0, ch.info.file.lastIndexOf("/") + 1) : "";
  expanded.add(ch.info.file);
  showMode();
  if (ch.mode === "visual" && ch.state) {
    // section numbers depend on the chapters before this one: refresh on every switch
    if (ch.numbered) ch.state = ch.state.apply(setNumbering(ch.state, { h1Before: h1Before(ch), pages: pageMap }));
    view.updateState(ch.state);
    requestAnimationFrame(() => {
      if (focusPos !== undefined) revealPos(focusPos);
      else $("scroller").scrollTop = ch.scrollTop;
    });
  }
  updateBanner();
  renderOutline();
  updateToolbar();
  updateTitle();
  updatePos();
}

function revealPos(pos: number, to?: number) {
  if (!current?.state) return;
  const doc = view.state.doc;
  const p = Math.max(0, Math.min(pos, doc.content.size));
  const sel = TextSelection.create(doc, Math.min(p + 1, doc.content.size), to !== undefined ? Math.min(to, doc.content.size) : undefined);
  view.dispatch(view.state.tr.setSelection(to !== undefined ? TextSelection.create(doc, p, to) : TextSelection.near(sel.$from)));
  view.focus();
  const coords = view.coordsAtPos(Math.min(p + 1, doc.content.size));
  const sc = $("scroller");
  const r = sc.getBoundingClientRect();
  sc.scrollTop += coords.top - r.top - r.height / 3;
}

function showMode() {
  const ch = current!;
  const src = ch.mode === "source";
  $("scroller").hidden = src || pagesShown;
  $("source").hidden = !src || pagesShown;
  $("pages").hidden = !pagesShown;
  document.body.classList.toggle("source-mode", src);
  $("b-mode").title = src ? "Back to the visual editor (Ctrl+/)" : "Markdown source (Ctrl+/)";
  $("b-mode").classList.toggle("on", src);
  if (src) $<HTMLTextAreaElement>("source").value = ch.sourceText;
}

async function toggleMode() {
  const ch = current;
  if (!ch) return;
  if (ch.mode === "visual") {
    ch.sourceText = ch.state ? serializeDoc(ch.state.doc) : ch.savedText;
    ch.mode = "source";
    showMode();
    $("source").focus();
  } else {
    const text = $<HTMLTextAreaElement>("source").value;
    try {
      const doc = pandocToDoc(JSON.parse(await host.parse(text)), text);
      ch.sourceText = text;
      ch.state = makeState(ch, doc);
      ch.error = "";
      ch.mode = "visual";
      ch.dirty = !ch.savedDoc || !doc.eq(ch.savedDoc);
      view.updateState(ch.state);
      showMode();
      updateBanner();
      renderOutline();
      updateTitle();
    } catch (e: any) {
      toast("Cannot show this as a visual page: " + (e.message || e), "error");
    }
  }
}

// ------------------------------------------------------------------ saving
function currentMarkdown(ch: Chapter): string {
  if (ch === current && ch.mode === "source") ch.sourceText = $<HTMLTextAreaElement>("source").value;
  if (ch.mode === "source" || !ch.state) return ch.sourceText.replace(/\r\n?/g, "\n");
  return serializeDoc(ch.state.doc);
}

function isDirty(ch: Chapter): boolean {
  if (ch === current && ch.mode === "source") return $<HTMLTextAreaElement>("source").value.replace(/\r\n?/g, "\n") !== ch.savedText;
  if (ch.mode === "source") return ch.sourceText !== ch.savedText;
  return ch.dirty;
}

async function save(ch: Chapter | null, quiet = false): Promise<boolean> {
  if (!ch) return false;
  const md = currentMarkdown(ch);
  try {
    if (md !== ch.savedText) await host.writeFile(ch.info.file, md);
    ch.savedText = md;
    if (ch.mode === "visual" && ch.state) ch.savedDoc = ch.state.doc;
    else ch.sourceText = md;
    ch.dirty = false;
    ch.externalChange = false;
    if (!quiet) toast(`Saved ${ch.info.name}`, "ok");
    afterSave();
    return true;
  } catch (e: any) {
    toast(`Could not save ${ch.info.name}: ${e.message || e}`, "error");
    return false;
  }
}

async function saveAll(quiet = false) {
  let n = 0;
  for (const ch of chapters) if (isDirty(ch)) { if (await save(ch, true)) n++; }
  if (!quiet) toast(n ? `Saved ${n} file(s)` : "Nothing to save", n ? "ok" : "info");
  return n;
}

function afterSave() {
  pagesOutdated = true;
  renderOutline();
  updateTitle();
  updatePagesStatus();
  refreshGit();
  if ($<HTMLInputElement>("auto-pages").checked) schedulePagination();
}

function updateTitle() {
  const ch = current;
  const dirty = ch ? isDirty(ch) : false;
  $("s-file").textContent = ch ? ch.info.file : "";
  $("s-file").classList.toggle("dirty", dirty);
  $("b-save").classList.toggle("dirty", dirty);
  document.title = (dirty ? "• " : "") + (ch ? ch.info.name + " – " : "") + (course?.title || "Course Editor");
}

// ------------------------------------------------------------------ outline & search
const headingCache = new WeakMap<PMNode, HeadingInfo[]>();
function chapterHeadings(ch: Chapter): HeadingInfo[] {
  if (!ch.state) return [];
  const doc = ch.state.doc;
  let h = headingCache.get(doc);
  if (!h) { h = headings(doc, ch.numbered ? h1Before(ch) : 0).map(x => (ch.numbered ? x : { ...x, number: null })); headingCache.set(doc, h); }
  return h;
}

let outlineTimer = 0;
function renderOutlineSoon() { clearTimeout(outlineTimer); outlineTimer = window.setTimeout(renderOutline, 400); }

function renderOutline() {
  const q = $<HTMLInputElement>("search").value.trim();
  if (q.length >= 2) return renderSearch(q);
  const box = $("outline");
  const scroll = box.scrollTop;
  box.innerHTML = "";
  const curHeading = current?.state ? currentHeading() : null;
  for (const ch of chapters) {
    const hs = chapterHeadings(ch);
    const h1 = hs.find(h => h.level === 1);
    const wrap = document.createElement("div");
    wrap.className = "ch" + (ch === current ? " active" : "") + (expanded.has(ch.info.file) ? " open" : "");
    const row = document.createElement("div");
    row.className = "ch-row";
    const tog = span("ch-toggle", hs.length > 1 ? (expanded.has(ch.info.file) ? "▾" : "▸") : "");
    tog.onclick = e => { e.stopPropagation(); expanded.has(ch.info.file) ? expanded.delete(ch.info.file) : expanded.add(ch.info.file); renderOutline(); };
    row.append(tog, span("num", h1?.number ?? ""), span("ttl", h1?.text || ch.info.name));
    if (ch.error) row.append(span("err-dot", "!"));
    if (isDirty(ch)) row.append(span("dirty-dot", ""));
    if (h1?.number && pageMap[h1.number] !== undefined) row.append(span("pg", String(pageMap[h1.number])));
    row.title = ch.info.file;
    row.onclick = () => openChapter(ch, ch === current ? 0 : undefined);
    wrap.appendChild(row);
    const list = document.createElement("div");
    list.className = "hds";
    for (const h of hs) {
      if (h.level === 1 || h.level > 3) continue;
      const r = document.createElement("div");
      r.className = `hd-row l${h.level}` + (ch === current && curHeading && curHeading.pos === h.pos ? " current" : "");
      r.append(span("num", h.number ?? ""), span("ttl", h.text));
      if (h.number && pageMap[h.number] !== undefined) r.append(span("pg", String(pageMap[h.number])));
      r.title = h.text;
      r.onclick = () => openChapter(ch, h.pos);
      list.appendChild(r);
    }
    wrap.appendChild(list);
    box.appendChild(wrap);
  }
  box.scrollTop = scroll;
}

function renderSearch(q: string) {
  const box = $("outline");
  box.innerHTML = "";
  const needle = q.toLowerCase();
  let total = 0;
  for (const ch of chapters) {
    const hits: { from: number; to: number; text: string; off: number }[] = [];
    const doc = ch.state?.doc;
    if (doc) {
      doc.descendants((n, pos) => {
        if (!n.isTextblock) return n.type.name !== "region";
        const text = n.textContent;
        let i = text.toLowerCase().indexOf(needle);
        while (i >= 0 && hits.length < 50) {
          const from = textOffsetToPos(n, pos, i);
          hits.push({ from, to: textOffsetToPos(n, pos, i + q.length), text, off: i });
          i = text.toLowerCase().indexOf(needle, i + needle.length);
        }
        return false;
      });
    } else {
      const t = ch.sourceText.toLowerCase();
      if (t.includes(needle)) hits.push({ from: -1, to: -1, text: ch.sourceText.slice(Math.max(0, t.indexOf(needle) - 40), t.indexOf(needle) + 80), off: 40 });
    }
    if (!hits.length) continue;
    total += hits.length;
    const g = document.createElement("div");
    g.className = "hit-group";
    g.textContent = `${chapterHeadings(ch).find(h => h.level === 1)?.text || ch.info.name} (${hits.length})`;
    box.appendChild(g);
    for (const h of hits) {
      const r = document.createElement("div");
      r.className = "hit-row";
      const a = Math.max(0, h.off - 40), b = Math.min(h.text.length, h.off + q.length + 60);
      r.append(document.createTextNode((a > 0 ? "…" : "") + h.text.slice(a, h.off)));
      const m = document.createElement("mark");
      m.textContent = h.text.slice(h.off, h.off + q.length);
      r.append(m, document.createTextNode(h.text.slice(h.off + q.length, b) + (b < h.text.length ? "…" : "")));
      r.onclick = async () => { await openChapter(ch, h.from >= 0 ? h.from : undefined); if (h.from >= 0) revealPos(h.from, h.to); };
      box.appendChild(r);
    }
  }
  if (!total) { const e = document.createElement("div"); e.className = "hit-group"; e.textContent = "No matches"; box.appendChild(e); }
}

/** document position of the k-th character of a textblock's textContent */
function textOffsetToPos(block: PMNode, blockPos: number, k: number): number {
  let pos = blockPos + 1, left = k;
  let result = -1;
  block.forEach((child, offset) => {
    if (result >= 0) return;
    const len = child.isText ? child.text!.length : 0;
    if (left <= len && child.isText) { result = blockPos + 1 + offset + left; return; }
    left -= len;
    pos = blockPos + 1 + offset + child.nodeSize;
  });
  return result >= 0 ? result : pos;
}

const span = (cls: string, text: string) => { const s = document.createElement("span"); s.className = cls; s.textContent = text; return s; };

function currentHeading(): HeadingInfo | null {
  if (!current?.state) return null;
  const pos = view.state.selection.from;
  let best: HeadingInfo | null = null;
  for (const h of chapterHeadings(current)) { if (h.pos <= pos) best = h; else break; }
  return best;
}

let posTimer = 0;
function updatePosSoon() { clearTimeout(posTimer); posTimer = window.setTimeout(updatePos, 150); }
let lastHeadingPos = -1;
function updatePos() {
  const h = currentHeading();
  let text = "";
  if (h) {
    text = (h.number ? h.number + " " : "") + h.text;
    if (h.number) {
      // nearest page number at or above the cursor
      const hs = chapterHeadings(current!);
      for (let i = hs.indexOf(h); i >= 0; i--) {
        const p = hs[i].number ? pageMap[hs[i].number!] : undefined;
        if (p !== undefined) { text += `  ·  page ≈ ${p}${pagesOutdated ? " (before your last edits)" : ""}`; break; }
      }
    }
  }
  $("s-pos").textContent = text;
  if ((h?.pos ?? -1) !== lastHeadingPos) { lastHeadingPos = h?.pos ?? -1; renderOutline(); }
}

function followLink(href: string) {
  if (href.startsWith("#")) {
    const id = href.slice(1);
    for (const ch of chapters) {
      const h = chapterHeadings(ch).find(x => x.id === id);
      if (h) { openChapter(ch, h.pos); return; }
    }
    toast(`No heading with id "${id}"`, "error");
  } else host.openPath(href).catch(() => window.open(href, "_blank"));
}

// ------------------------------------------------------------------ toolbar
type Cmd = (state: EditorState, dispatch?: (tr: Transaction) => void, view?: EditorView) => boolean;
const run = (cmd: Cmd) => () => { if (current?.mode !== "visual") return; cmd(view.state, view.dispatch, view); view.focus(); };

function wireToolbar() {
  $("b-save").onclick = () => save(current);
  $("b-undo").onclick = run(undo);
  $("b-redo").onclick = run(redo);
  $("b-strong").onclick = run(toggleMark(schema.marks.strong));
  $("b-em").onclick = run(toggleMark(schema.marks.em));
  $("b-code").onclick = run(toggleMark(schema.marks.code));
  $("b-link").onclick = run(editLink);
  $("b-clear").onclick = run(clearFormatting);
  $("b-ul").onclick = run(toggleBullet);
  $("b-ol").onclick = run(toggleOrdered);
  $("b-indent").onclick = run(sinkListItem(schema.nodes.list_item));
  $("b-outdent").onclick = run(liftListItem(schema.nodes.list_item));
  $("b-note").onclick = run(toggleDiv("note"));
  $("b-callout").onclick = run(toggleDiv("callout"));
  $("b-caption").onclick = run(toggleDiv("caption"));
  $("b-hr").onclick = run(insertHr);
  $("b-table").onclick = run(insertTable);
  $<HTMLSelectElement>("b-block").onchange = e => {
    const v = (e.target as HTMLSelectElement).value;
    run(v === "p" ? setParagraph : v === "code" ? setCode : setHeading(+v.slice(1)))();
  };
  $("b-image").onclick = async () => {
    if (current?.mode !== "visual") return;
    const rel = await host.pickImage();
    if (rel) insertImage(rel);
  };
  $("b-diagram").onclick = async () => {
    if (current?.mode !== "visual") return;
    const names = await host.listDiagrams();
    const r = await editField("Insert diagram", [
      { key: "name", label: `Diagram folder in assets/diagrams (${names.join(", ") || "none yet"})`, value: names[0] || "" },
      { key: "height", label: "Height (px)", value: "480" },
    ]);
    if (r?.name) run(insertDiagram(r.name.trim(), r.height.trim()))();
  };
  $("b-mode").onclick = () => toggleMode();
  $("b-pages").onclick = () => togglePages();
  $("b-commit").onclick = () => commitDialog(false);
  $("b-publish").onclick = () => publish();

  const menu = $("b-build").parentElement!;
  $("b-build").onclick = e => { e.stopPropagation(); menu.classList.toggle("open"); };
  document.addEventListener("click", () => menu.classList.remove("open"));
  menu.querySelectorAll<HTMLButtonElement>("[data-job]").forEach(b => (b.onclick = () => startJob(b.dataset.job as JobKind)));
  menu.querySelectorAll<HTMLButtonElement>("[data-open]").forEach(b => (b.onclick = () => host.openPath(b.dataset.open!).catch(e => toast(String(e.message || e), "error"))));
  $("b-log").onclick = () => { $("log").hidden = false; };
  $("log-close").onclick = () => { $("log").hidden = true; };
  $("log-cancel").onclick = () => { if (shownJob) host.cancel(shownJob); };

  $("source").addEventListener("input", () => { updateTitle(); renderOutlineSoon(); });
  $("search").addEventListener("input", () => renderOutline());

  const auto = $<HTMLInputElement>("auto-pages");
  auto.checked = localStorage.getItem("autoPages") === "1";
  auto.onchange = () => { localStorage.setItem("autoPages", auto.checked ? "1" : "0"); if (auto.checked && pagesOutdated) schedulePagination(); };

  document.addEventListener("keydown", e => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.shiftKey && e.key.toLowerCase() === "s") { e.preventDefault(); saveAll(); }
    else if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); save(current); }
    else if (mod && e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); $("search").focus(); ($("search") as HTMLInputElement).select(); }
    else if (mod && e.key === "/") { e.preventDefault(); toggleMode(); }
    else if (e.key === "Escape" && document.activeElement === $("search")) { ($("search") as HTMLInputElement).value = ""; renderOutline(); view.focus(); }
  });
}

function updateToolbar() {
  if (!current || current.mode !== "visual") return;
  const st = view.state;
  $("b-strong").classList.toggle("on", markActive(st, schema.marks.strong));
  $("b-em").classList.toggle("on", markActive(st, schema.marks.em));
  $("b-code").classList.toggle("on", markActive(st, schema.marks.code));
  $("b-link").classList.toggle("on", markActive(st, schema.marks.link));
  const list = findAncestor(st, n => n.type === schema.nodes.bullet_list || n.type === schema.nodes.ordered_list);
  $("b-ul").classList.toggle("on", list?.node.type === schema.nodes.bullet_list);
  $("b-ol").classList.toggle("on", list?.node.type === schema.nodes.ordered_list);
  const div = findAncestor(st, n => n.type === schema.nodes.div);
  for (const k of ["note", "callout", "caption"]) $("b-" + k).classList.toggle("on", !!div && (div.node.attrs.classes as string[]).includes(k));
  $<HTMLSelectElement>("b-block").value = blockTypeName(st);
  ($("b-undo") as HTMLButtonElement).disabled = !undo(st);
  ($("b-redo") as HTMLButtonElement).disabled = !redo(st);
}

function insertImage(rel: string) {
  // the host returns a path relative to the course root; chapters live one folder down
  const src = ctx.fileDir ? "../".repeat(ctx.fileDir.split("/").filter(Boolean).length) + rel : rel;
  run(insertNode(schema.nodes.image.create({ src, alt: "", kv: [["width", "60%"]] })))();
}

function handleFiles(files: FileList | undefined | null): boolean {
  const imgs = [...(files || [])].filter(f => f.type.startsWith("image/"));
  if (!imgs.length || current?.mode !== "visual") return false;
  for (const f of imgs) {
    const r = new FileReader();
    r.onload = async () => {
      const b64 = String(r.result).split(",")[1];
      const rel = await host.saveImage(f.name || "pasted.png", b64);
      insertImage(rel);
      toast(`Image saved as ${rel}`, "ok");
    };
    r.readAsDataURL(f);
  }
  return true;
}

// ------------------------------------------------------------------ pages view & pagination
let pagesShown = false;
function togglePages() {
  pagesShown = !pagesShown;
  $("b-pages").classList.toggle("on", pagesShown);
  if (pagesShown) {
    const f = $<HTMLIFrameElement>("pages");
    f.src = new URL("dist/index.html?t=" + encodeURIComponent(pageStamp), new URL(course.assetBase, location.href)).href;
  }
  if (current) showMode();
}

async function refreshPageMap() {
  const pm = await host.pageMap().catch(() => null);
  pageMap = pm?.pages || {};
  pageStamp = pm?.stamp || "";
  for (const ch of chapters) {
    if (ch.state && ch.numbered) ch.state = ch.state.apply(setNumbering(ch.state, { pages: pageMap }));
  }
  if (current?.state && current.mode === "visual") view.updateState(current.state);
  updatePagesStatus();
  renderOutline();
}

function updatePagesStatus() {
  const el = $("s-pages");
  const running = [...jobs.values()].some(j => j.kind === "pages" || j.kind === "web" || j.kind === "all");
  if (running) { el.innerHTML = '<span class="spin"></span>updating page numbers…'; return; }
  if (!pageStamp) { el.textContent = "no page numbers yet (Build → Website)"; return; }
  const when = new Date(pageStamp);
  el.textContent = `pages from ${when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` + (pagesOutdated ? " · outdated" : "");
  el.title = `Page numbers come from the last pagination (${when.toLocaleString()})`;
}

let paginationTimer = 0;
function schedulePagination() {
  clearTimeout(paginationTimer);
  paginationTimer = window.setTimeout(() => {
    if ([...jobs.values()].some(j => j.kind !== "check")) { schedulePagination(); return; }
    startJob("pages", true);
  }, 4000);
}

// ------------------------------------------------------------------ build jobs
async function startJob(kind: JobKind, background = false) {
  $("b-build").parentElement!.classList.remove("menu");
  $("b-build").parentElement!.classList.add("menu");
  const unsaved = chapters.filter(isDirty);
  if (unsaved.length) {
    await saveAll(true);
    toast(`Saved ${unsaved.length} file(s) before building`, "info");
  }
  try {
    const id = await host.run(kind);
    jobs.set(id, { kind, log: "" });
    if (!background) { shownJob = id; $("log-text").textContent = ""; $("log").hidden = false; $("log-title").textContent = `Build log – python build.py ${kind === "pages" ? "web" : kind}`; }
    updateJobStatus();
  } catch (e: any) { toast(`Could not start the build: ${e.message || e}`, "error"); }
}

function updateJobStatus() {
  const running = [...jobs.entries()];
  $("s-job").innerHTML = running.length ? `<span class="spin"></span>${running.map(([, j]) => (j.kind === "pages" ? "paginating" : "build " + j.kind)).join(", ")}` : "";
  $("log-cancel").hidden = !jobs.has(shownJob);
  updatePagesStatus();
}

function wireJobs() {
  on("jobLog", ({ id, text }) => {
    const j = jobs.get(id);
    if (j) j.log += text;
    if (id === shownJob) { const pre = $("log-text"); pre.textContent += text; pre.scrollTop = pre.scrollHeight; }
  });
  on("job", async ({ id, kind, state, code }) => {
    if (state !== "done") return;
    const j = jobs.get(id);
    jobs.delete(id);
    updateJobStatus();
    const ok = code === 0;
    if (kind === "pages" || kind === "web" || kind === "all") {
      if (ok) { pagesOutdated = chapters.some(isDirty); await refreshPageMap(); if (pagesShown) { pagesShown = false; togglePages(); } }
    }
    if (kind === "pages") {
      if (!ok) toast("Background pagination failed (see Build log)", "error", { label: "Show log", run: () => { shownJob = id; $("log-text").textContent = j?.log || ""; $("log").hidden = false; } });
      return;
    }
    if (!ok) { toast(`build ${kind} failed (exit ${code})`, "error"); $("log").hidden = false; return; }
    if (kind === "pdf" || kind === "all") toast("PDF built", "ok", { label: "Open PDF", run: () => host.openPath("dist/Platform_Development_4.pdf") });
    else if (kind === "check") toast(/check: OK/.test(j?.log || "") ? "Check: no problems" : "Check found problems (see log)", /check: OK/.test(j?.log || "") ? "ok" : "error");
    else toast(`build ${kind} finished`, "ok");
  });
}

// ------------------------------------------------------------------ git
async function refreshGit() {
  if (!course.git) { $("g-branch").textContent = "no git"; return; }
  const badge = (id: string, n: number) => { const b = $(id).querySelector<HTMLElement>(".badge")!; b.hidden = !n; b.textContent = String(n); };
  try {
    git = await host.gitStatus();
    const changed = git.files.length;
    $("g-branch").innerHTML = icon("branch") + `<span>${git.branch}${git.ahead ? ` ↑${git.ahead}` : ""}${git.behind ? ` ↓${git.behind}` : ""}</span>`;
    $("g-branch").title = `Branch ${git.branch}` + (git.ahead ? `, ${git.ahead} commit(s) not published yet` : "") + (git.behind ? `, ${git.behind} commit(s) to pull` : "");
    badge("b-commit", changed);
    ($("b-commit") as HTMLButtonElement).disabled = !changed && !chapters.some(isDirty);
    badge("b-publish", git.ahead);
  } catch (e: any) { $("g-branch").textContent = "git error"; $("g-branch").title = String(e.message || e); }
}

async function commitDialog(thenPublish: boolean) {
  if (chapters.some(isDirty)) await saveAll(true);
  await refreshGit();
  if (!git || !git.files.length) { toast("No changes to commit", "info"); return false; }
  const body = document.createElement("div");
  const list = document.createElement("div");
  list.className = "commit-files";
  const diff = document.createElement("pre");
  diff.className = "commit-diff";
  diff.textContent = "Click a file to see its changes.";
  const boxes: HTMLInputElement[] = [];
  for (const f of git.files) {
    const l = document.createElement("label");
    const cb = document.createElement("input");
    cb.type = "checkbox"; cb.checked = true; cb.value = f.path;
    boxes.push(cb);
    l.append(cb, span("st", f.status), span("", f.path));
    l.onclick = async e => {
      if (e.target === cb) return;
      const d = await host.gitDiff(f.path).catch(err => String(err));
      diff.innerHTML = "";
      for (const line of (d || "(new or binary file)").split("\n")) {
        const s = span(line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : line.startsWith("@@") ? "hunk" : "", line + "\n");
        diff.appendChild(s);
      }
    };
    list.appendChild(l);
  }
  const msg = document.createElement("textarea");
  msg.placeholder = "What did you change? (commit message)";
  msg.rows = 3;
  msg.style.cssText = "width:100%;padding:6px 8px;border:1px solid var(--line-strong);border-radius:7px;background:var(--bg0);color:var(--text);font:13px 'Segoe UI'";
  body.append(list, diff, msg);
  setTimeout(() => msg.focus(), 50);
  const choice = await custom("Commit changes", body, [
    { label: "Cancel", value: null },
    { label: "Commit", value: "commit" },
    { label: "Commit & Publish", primary: true, value: "publish" },
  ]);
  if (!choice) return false;
  const files = boxes.filter(b => b.checked).map(b => b.value);
  const message = msg.value.trim();
  if (!files.length || !message) { toast("Pick at least one file and write a message", "error"); return false; }
  try {
    await host.gitCommit(message, files);
    toast(`Committed ${files.length} file(s)`, "ok");
  } catch (e: any) { toast("Commit failed: " + (e.message || e), "error"); return false; }
  await refreshGit();
  if (choice === "publish" || thenPublish) await publish(true);
  return true;
}

async function publish(skipCommitCheck = false) {
  await refreshGit();
  if (!skipCommitCheck && git && (git.files.length || chapters.some(isDirty))) {
    const c = await confirmBox("Publish", "There are uncommitted changes. Publishing sends only committed work.\nCommit them first?", [
      { label: "Cancel", value: "" }, { label: "Publish without them", value: "push" }, { label: "Commit first…", value: "commit", primary: true },
    ]);
    if (!c) return;
    if (c === "commit") { await commitDialog(true); return; }
  }
  if (git && !git.ahead) { toast("Nothing to publish: everything is already on GitHub", "info"); return; }
  try {
    toast("Publishing…", "info");
    await host.gitPush();
    toast("Published. GitHub Actions now builds the PDF + site and deploys it to Firebase (a few minutes).", "ok");
  } catch (e: any) { toast("Push failed: " + (e.message || e), "error"); }
  refreshGit();
}

// ------------------------------------------------------------------ external changes & closing
function updateBanner() {
  const b = $("banner");
  const ch = current;
  b.innerHTML = "";
  b.className = "";
  if (!ch) { b.hidden = true; return; }
  if (ch.error) {
    b.className = "error";
    b.append(span("", ch.error));
    b.hidden = false;
  } else if (ch.externalChange) {
    b.append(span("", `${ch.info.file} was changed outside the editor.`));
    const reload = document.createElement("button");
    reload.textContent = "Load their version";
    reload.onclick = async () => { await loadChapter(ch.info, ch); current = null; openChapter(ch); };
    const keep = document.createElement("button");
    keep.textContent = "Keep mine";
    keep.onclick = () => { ch.externalChange = false; updateBanner(); };
    b.append(reload, keep);
    b.hidden = false;
  } else b.hidden = true;
}

function wireHostEvents() {
  on("fileChanged", async ({ file }) => {
    const ch = chapters.find(c => c.info.file === file);
    if (!ch) return;
    const text = (await host.readFile(file).catch(() => null))?.replace(/\r\n?/g, "\n");
    if (text === undefined || text === null || text === ch.savedText) return;
    if (!isDirty(ch)) {
      await loadChapter(ch.info, ch);
      if (ch === current) { current = null; await openChapter(ch); }
      renderOutline();
      toast(`${ch.info.name} reloaded (changed on disk)`, "info");
    } else { ch.externalChange = true; if (ch === current) updateBanner(); }
  });
  on("closing", async () => {
    const dirty = chapters.filter(isDirty);
    if (!dirty.length) return host.confirmClose(true);
    const c = await confirmBox("Unsaved changes", `${dirty.map(d => d.info.name).join(", ")} ha${dirty.length > 1 ? "ve" : "s"} unsaved changes.`, [
      { label: "Cancel", value: "" }, { label: "Discard", value: "discard" }, { label: "Save all", value: "save", primary: true },
    ]);
    if (!c) return host.confirmClose(false);
    if (c === "save") await saveAll(true);
    host.confirmClose(true);
  });
  window.addEventListener("beforeunload", e => { if (!inDesktop && chapters.some(isDirty)) e.preventDefault(); });
}

// ------------------------------------------------------------------ start
async function start() {
  applyIcons();
  wireToolbar();
  wireJobs();
  wireHostEvents();
  createView();
  let c = await host.course();
  while (!c) {
    const r = await confirmBox("Open a course", "Choose the folder of a course repository (the folder with book.yaml and chapters/).", [{ label: "Choose folder…", value: "open", primary: true }]);
    if (r) c = await host.openCourse();
  }
  course = c;
  $("course-title").textContent = course.title;
  ctx.assetBase = course.assetBase;
  ctx.render = md => host.render(md);
  await loadBookStyles(course.assetBase);
  $("outline").textContent = "Loading chapters…";
  const loaded = await Promise.all(course.chapters.map(info => loadChapter(info)));
  chapters.push(...loaded);
  // states were created before all chapters were known: recompute numbering offsets
  for (const ch of chapters) if (ch.state && ch.numbered) ch.state = ch.state.apply(setNumbering(ch.state, { h1Before: h1Before(ch) }));
  await refreshPageMap();
  pagesOutdated = false;
  updatePagesStatus();
  const last = localStorage.getItem("lastFile:" + course.root);
  await openChapter(chapters.find(ch => ch.info.file === last) || chapters[0]);
  window.addEventListener("beforeunload", () => { if (current) localStorage.setItem("lastFile:" + course.root, current.info.file); });
  setInterval(() => { if (current) localStorage.setItem("lastFile:" + course.root, current.info.file); }, 5000);
  refreshGit();
  setInterval(refreshGit, 60000);
  const broken = chapters.filter(c => c.error);
  if (broken.length) toast(`${broken.length} file(s) open in source mode only: ${broken.map(b => b.info.name).join(", ")}`, "error");
}

start().catch(e => {
  document.body.innerHTML = `<pre style="padding:20px;color:#a00;white-space:pre-wrap">Could not start the editor:\n${e.stack || e}</pre>`;
});
