import "./styles/app.css";
import "./styles/editor.css";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { Node as PMNode } from "prosemirror-model";
import { toggleMark } from "prosemirror-commands";
import { undo, redo } from "prosemirror-history";
import { liftListItem, sinkListItem } from "prosemirror-schema-list";
import { host, on, inDesktop, type CourseInfo, type ChapterInfo, type GitStatus, type JobKind, type Book } from "./bridge";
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
import { uidPlugin, assignUids, docUids, missingUids, insertUidsInText, uidOf } from "./editor/uids";
import { statusPlugin, refreshStatus, pillCtx } from "./editor/statusPills";
import { loadStatus, setStatus, statusOf, progress, onStatusChange, setTitleLookup, saveStatusNow } from "./status";
import { openStatusMenu, statusSettings } from "./ui/statusUi";
import { parse as parseYaml } from "yaml";
import { linkPlugin, refreshLinks, linkCtx, linkKey } from "./editor/linkLines";
import { highlightPlugin, loadHighlightConfig } from "./editor/highlight";
import { pageBreakPlugin, setPageBreaks, type BreakStyle } from "./editor/pageBreaks";
import type { PageBreak } from "./bridge";
import { layoutChapter, type ChapterLayout } from "./livePages";
import { loadLinks, saveLinksNow, setLinkLabels, onLinksChange, coverage, gapIndexes } from "./links";
import { sectionsOf, type Section } from "./suggest";
import { pickTheory, linkOverview, type LinkEnv } from "./ui/linkUi";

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
// page numbers per book, from the last pagination (dist/index.html, dist-exercises/index.html)
const BOOKS: Book[] = ["syllabus", "exercises"];
const BOOK_LABEL: Record<Book, string> = { syllabus: "Syllabus", exercises: "Exercises" };
const pageMaps: Record<Book, { pages: Record<string, number>; stamp: string; outdated: boolean; total: number }> = {
  syllabus: { pages: {}, stamp: "", outdated: false, total: 0 }, exercises: { pages: {}, stamp: "", outdated: false, total: 0 },
};
// live pagination (livePages.ts): file -> its chapter laid out on its own, from the text it had then
const live = new Map<string, ChapterLayout & { text: string }>();
// what is shown: the last build, with the live chapters put in and the chapters after them shifted (compose)
const shown: Record<Book, { pages: Record<string, number>; breaks: PageBreak[] }> = {
  syllabus: { pages: {}, breaks: [] }, exercises: { pages: {}, breaks: [] },
};
const pagesOf = (ch: Chapter) => shown[ch.info.book].pages;
// where every page starts (last pagination), drawn in the text as page breaks; style from the status-bar toggle
const pageBreaks: Record<Book, PageBreak[]> = { syllabus: [], exercises: [] };
const BREAK_STYLES: BreakStyle[] = ["none", "line", "full"];
let breakStyle: BreakStyle = BREAK_STYLES.find(s => s === localStorage.getItem("pageBreaks")) || "none";
/** per book, from its book.yaml (build.py reads the same keys): number of the first chapter, name of the PDF */
const bookCfg: Record<Book, { first: number; pdf: string; order: string[] | null }> = {
  syllabus: { first: 1, pdf: "book.pdf", order: null }, exercises: { first: 1, pdf: "", order: null },
};
const BOOK_YAML: Record<Book, string> = { syllabus: "book.yaml", exercises: "exercises/book.yaml" };
async function loadBookConfig() {
  for (const [book, file] of Object.entries(BOOK_YAML) as [Book, string][]) {
    let y: any = {};
    try { y = parseYaml(await host.readFile(file)) || {}; } catch { /* no book.yaml: defaults */ }
    bookCfg[book].order = Array.isArray(y.chapters) ? y.chapters.map(String) : null;
    const first = parseInt(y.first_chapter, 10);
    bookCfg[book].first = Number.isFinite(first) ? first : 1;
    const title = String(y.title || course.title || "book");
    bookCfg[book].pdf = String(y.pdf_name || title.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") + ".pdf");
  }
}
const syllabusPdf = () => "dist/" + bookCfg.syllabus.pdf;
const curBook = (): Book => current?.info.book || "syllabus";
/** job kind for a book: "all" -> "ex-all" for the exercises */
const jobFor = (book: Book, kind: string) => (book === "exercises" ? "ex-" + kind : kind) as JobKind;
const jobBook = (kind: JobKind): Book => (kind.startsWith("ex-") ? "exercises" : "syllabus");
const jobBase = (kind: JobKind) => kind.replace(/^ex-/, "");
/** the exercises are PDFs only: one per file (build.py exercises pdf), which also gives their page numbers */
const exercisePdf = (ch: Chapter) => `dist-exercises/${ch.info.name.replace(/\.md$/, "")}.pdf`;
const paginates = (kind: JobKind) => ["pages", "web", "all"].includes(jobBase(kind)) || (jobBook(kind) === "exercises" && jobBase(kind) === "pdf");
let git: GitStatus | null = null;
const jobs = new Map<number, { kind: JobKind; log: string }>();
let shownJob = 0;
const expanded = new Set<string>();

// ------------------------------------------------------------------ loading
async function loadChapter(info: ChapterInfo, existing?: Chapter): Promise<Chapter> {
  const ch: Chapter = existing || {
    info, savedText: "", savedDoc: null, state: null, mode: "visual", sourceText: "", error: "", dirty: false,
    numbered: !info.excluded && !isFrontPage(info), scrollTop: 0, externalChange: false,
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

/** number of this file's first chapter: first_chapter of its book.yaml + the numbered chapters before it in its book */
function h1Before(ch: Chapter): number {
  let n = bookCfg[ch.info.book].first;
  for (const c of chapters) {
    if (c === ch) break;
    if (c.info.book === ch.info.book && c.numbered && c.state) n += countChapters(c.state.doc);
  }
  return n;
}

function makeState(ch: Chapter, doc: PMNode): EditorState {
  return EditorState.create({
    doc,
    plugins: plugins(() => save(current), [
      uidPlugin(u => uidTakenElsewhere(ch, u)), statusPlugin(), linkPlugin(ch.info.book), highlightPlugin(),
      ...(ch.numbered ? [numberingPlugin(h1Before(ch), pagesOf(ch))] : []),
      pageBreakPlugin(shown[ch.info.book].breaks, breakStyle),
    ]),
  });
}

// ------------------------------------------------------------------ heading uids & review status
const uidCache = new WeakMap<PMNode, Set<string>>();
function uidsOf(ch: Chapter): Set<string> {
  if (!ch.state) return new Set();
  let s = uidCache.get(ch.state.doc);
  if (!s) { s = new Set(docUids(ch.state.doc)); uidCache.set(ch.state.doc, s); }
  return s;
}
const uidTakenElsewhere = (ch: Chapter, u: string) => chapters.some(c => c !== ch && uidsOf(c).has(u));
const chapterOfUid = (u: string) => chapters.find(c => uidsOf(c).has(u));
const treeOf = (ch: Chapter) => chapterHeadings(ch).map(h => ({ level: h.level, uid: h.uid }));

function pickStatus(uid: string, anchor: HTMLElement) {
  openStatusMenu(anchor, uid, id => {
    const ch = chapterOfUid(uid);
    setStatus(ch ? treeOf(ch) : [], uid, id);
  }, () => statusSettings(new Set(chapters.flatMap(c => [...uidsOf(c)]))));
}

/** status.yaml or links.yaml changed: redraw the pills and link lines in every open file, and the outline */
function statusChanged() {
  for (const ch of chapters) {
    if (!ch.state) continue;
    if (ch === current && ch.mode === "visual") view.dispatch(refreshStatus(view.state).setMeta(linkKey, true));
    else ch.state = ch.state.apply(refreshStatus(ch.state).setMeta(linkKey, true));
  }
  renderOutline();
}

// ------------------------------------------------------------------ exercises -> theory links (links.yaml)
/** "3.4 NetworkObject" for the syllabus, "Ex 2.3 Spawning players" for the exercises */
function headingLabel(uid: string): string | null {
  const ch = chapterOfUid(uid);
  const h = ch && chapterHeadings(ch).find(x => x.uid === uid);
  if (!ch || !h) return null;
  return (ch.info.book === "exercises" ? "Ex " : "") + (h.number ? h.number + " " : "") + h.text;
}
function gotoUid(uid: string) {
  const ch = chapterOfUid(uid);
  const h = ch && chapterHeadings(ch).find(x => x.uid === uid);
  if (ch && h) openChapter(ch, h.pos); else toast("That heading no longer exists", "error");
}
const sectionCache = new WeakMap<PMNode, Section[]>();
function sectionsOfChapter(ch: Chapter): Section[] {
  if (!ch.state) return [];
  let s = sectionCache.get(ch.state.doc);
  if (!s) { s = sectionsOf(ch.state.doc); sectionCache.set(ch.state.doc, s); }
  return s;
}
const isBookChapter = (ch: Chapter, book: Book) => ch.info.book === book && ch.numbered && !!ch.state;
/** headings of an exercise file with their coverage by theory links */
function exerciseCoverage(ch: Chapter) {
  const hs = chapterHeadings(ch);
  const cov = coverage(hs);
  return { hs, cov, gaps: gapIndexes(hs, cov) };
}
const linkEnv: LinkEnv = {
  theory: () => chapters.filter(c => isBookChapter(c, "syllabus")).flatMap(c => {
    const h1 = chapterHeadings(c).find(h => h.level === 1);
    const chapter = h1 ? `${h1.number ?? ""} ${h1.text}`.trim() : c.info.name;
    return sectionsOfChapter(c).map(sec => ({ sec, label: headingLabel(sec.uid) || sec.title, chapter }));
  }),
  exerciseSection: uid => {
    const ch = chapterOfUid(uid);
    if (!ch) return null;
    const secs = sectionsOfChapter(ch);
    const i = secs.findIndex(s => s.uid === uid);
    if (i < 0) return null;
    const q: Section = { ...secs[i], terms: new Map(secs[i].terms) };
    for (let j = i + 1; j < secs.length && secs[j].level > secs[i].level; j++)
      for (const [t, w] of secs[j].terms) q.terms.set(t, (q.terms.get(t) || 0) + w * 0.5);
    return q;
  },
  label: headingLabel,
  goto: gotoUid,
  gaps: () => chapters.filter(c => isBookChapter(c, "exercises")).map(c => {
    const { hs, cov, gaps } = exerciseCoverage(c);
    const counted = hs.map((h, i) => i).filter(i => hs[i].uid && cov[i] !== "ignored");
    const h1 = hs.find(h => h.level === 1);
    return {
      title: h1 ? `Ex ${h1.number ?? ""} ${h1.text}` : c.info.name,
      total: counted.length,
      covered: counted.filter(i => cov[i] !== "gap").length,
      items: gaps.filter(i => hs[i].uid).map(i => ({ uid: hs[i].uid, label: headingLabel(hs[i].uid) || hs[i].text })),
    };
  }),
  liveUids: () => new Set(chapters.flatMap(c => [...uidsOf(c)])),
};

/** save a file whose only change is new uids: edit just its heading lines when that gives the same document */
async function saveWithUids(ch: Chapter): Promise<boolean> {
  const doc = ch.state!.doc;
  const uids: string[] = [];
  doc.descendants(n => { if (n.type.name === "heading") { uids.push(uidOf(n)); return false; } return n.type.name !== "code_block"; });
  const text = insertUidsInText(ch.savedText, uids);
  if (text !== null) {
    try {
      const check = pandocToDoc(JSON.parse(await host.parse(text)), text);
      if (check.eq(doc)) {
        await host.writeFile(ch.info.file, text);
        ch.savedText = ch.sourceText = text;
        ch.savedDoc = doc;
        ch.dirty = false;
        ch.externalChange = false;
        afterSave(ch);
        return true;
      }
    } catch { /* fall back to a normal save */ }
  }
  return save(ch, true);
}

/** give every heading in every file a uid; files without unsaved changes are saved right away */
async function addUids() {
  const seen = new Set<string>();
  let files = 0, saved = 0;
  for (const ch of chapters) {
    if (!ch.state || ch.mode !== "visual") { for (const u of uidsOf(ch)) seen.add(u); continue; }
    const tr = assignUids(ch.state, u => seen.has(u));
    if (tr) {
      tr.setMeta("uids", true).setMeta("addToHistory", false);
      const wasDirty = isDirty(ch);
      if (ch === current) view.dispatch(tr); else ch.state = ch.state.apply(tr);
      files++;
      if (!wasDirty && await saveWithUids(ch)) saved++;
      else if (ch !== current) ch.dirty = true;
    }
    for (const u of uidsOf(ch)) seen.add(u);
  }
  updateBanner();
  renderOutline();
  updateTitle();
  toast(files ? `Added ids in ${files} file(s)` + (saved < files ? ` (${files - saved} with unsaved changes: save them to keep the ids)` : "") : "Every heading already has an id", "ok");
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
        if (tr.docChanged) { markDirtySoon(); scheduleLive(); }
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
    if (!$("banner").hidden && $("banner").className === "info") updateBanner();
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
  const bookChanged = current?.info.book !== ch.info.book;
  current = ch;
  if (bookChanged) {
    $("editor").classList.toggle("book-exercises", ch.info.book === "exercises");   // orange (assets/css/exercises.css)
    buildBook = ch.info.book;
    updateBuildMenu();
    updatePagesStatus();
    if (pagesShown) { pagesShown = false; togglePages(); }
  }
  ctx.fileDir = ch.info.file.includes("/") ? ch.info.file.slice(0, ch.info.file.lastIndexOf("/") + 1) : "";
  expanded.add(ch.info.file);
  showMode();
  if (ch.mode === "visual" && ch.state) {
    // section numbers depend on the chapters before this one: refresh on every switch
    if (ch.numbered) ch.state = ch.state.apply(setNumbering(ch.state, { h1Before: h1Before(ch), pages: pagesOf(ch) }));
    ch.state = ch.state.apply(refreshLinks(ch.state));       // labels of headings in other files may have changed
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
    afterSave(ch);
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

function afterSave(ch: Chapter) {
  pageMaps[ch.info.book].outdated = !live.has(ch.info.file);
  renderOutline();
  updateTitle();
  updatePagesStatus();
  refreshGit();
  if ($<HTMLInputElement>("auto-pages").checked) schedulePagination(ch.info.book);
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
  let book: Book | null = null, exclShown = false;
  const endBook = () => { if (book && !exclShown) box.appendChild(excludedTitle(book, true)); };   // drop target while dragging
  for (const ch of chapters) {
    if (ch.info.book !== book) {
      endBook();
      exclShown = false;
      book = ch.info.book;
      const t = document.createElement("div");
      t.className = "side-title";
      const b = book;
      const pr = progress(chapters.filter(c => c.info.book === b).flatMap(c => chapterHeadings(c).map(h => h.uid).filter(Boolean)));
      t.append(span("", BOOK_LABEL[book]));
      if (pr.total) {
        const pct = Math.round(100 * pr.done / pr.total);
        const bar = span("book-prog", `${pct}%`);
        bar.title = `${pr.done} of ${pr.total} headings checked`;
        bar.style.setProperty("--p", pct + "%");
        t.append(bar);
      }
      box.appendChild(t);
    }
    if (ch.info.excluded && !exclShown) { box.appendChild(excludedTitle(book!, false)); exclShown = true; }
    const pageMap = pagesOf(ch);
    const hs = chapterHeadings(ch);
    const h1 = hs.find(h => h.level === 1);
    const wrap = document.createElement("div");
    wrap.className = "ch" + (ch === current ? " active" : "") + (expanded.has(ch.info.file) ? " open" : "") + (ch.info.excluded ? " excluded" : "");
    const row = document.createElement("div");
    row.className = "ch-row";
    const tog = span("ch-toggle", hs.length > 1 ? (expanded.has(ch.info.file) ? "▾" : "▸") : "");
    tog.onclick = e => { e.stopPropagation(); expanded.has(ch.info.file) ? expanded.delete(ch.info.file) : expanded.add(ch.info.file); renderOutline(); };
    row.append(tog, statusDot(h1?.uid), span("num", h1?.number ?? ""), span("ttl", h1?.text || ch.info.name));
    if (ch.error) row.append(span("err-dot", "!"));
    if (ch.info.book === "exercises" && ch.numbered && ch.state) {
      const g = exerciseCoverage(ch).gaps.length;
      if (g) { const b = span("gaps", String(g)); b.title = `${g} part${g > 1 ? "s" : ""} without linked theory`; row.append(b); }
    }
    const cp = progress(hs.map(h => h.uid).filter(Boolean));
    if (cp.total) {
      const p = span("prog" + (cp.done === cp.total ? " complete" : ""), `${cp.done}/${cp.total}`);
      p.title = `${cp.done} of ${cp.total} headings checked (ignored ones not counted)`;
      row.append(p);
    }
    if (isDirty(ch)) row.append(span("dirty-dot", ""));
    if (h1?.number && pageMap[h1.number] !== undefined) row.append(span("pg", String(pageMap[h1.number])));
    row.title = ch.info.file;
    row.onclick = () => openChapter(ch, ch === current ? 0 : undefined);
    if (!isFrontPage(ch.info)) dragToReorder(row, ch);
    wrap.appendChild(row);
    const list = document.createElement("div");
    list.className = "hds";
    for (const h of hs) {
      if (h.level === 1 || h.level > 3) continue;
      const r = document.createElement("div");
      r.className = `hd-row l${h.level}` + (ch === current && curHeading && curHeading.pos === h.pos ? " current" : "");
      r.append(statusDot(h.uid), span("num", h.number ?? ""), span("ttl", h.text));
      if (h.number && pageMap[h.number] !== undefined) r.append(span("pg", String(pageMap[h.number])));
      r.title = h.text;
      r.onclick = () => openChapter(ch, h.pos);
      list.appendChild(r);
    }
    wrap.appendChild(list);
    box.appendChild(wrap);
  }
  endBook();
  box.scrollTop = scroll;
}

// ------------------------------------------------------------------ order of the chapters
// The chapters of a book and their order: `chapters:` in its book.yaml (build.py chapter_files reads the same list).
// Files in the folder that it doesn't list are not in the book: the outline shows them under "Not in the book".
// Without the list: every NN-name.md file, in file-name order. Dragging a chapter in the outline writes the list.
const isFrontPage = (info: ChapterInfo) => /(^|\/)frontpage\.md$/.test(info.file);

/** the host's files (by name) in book order, the ones not in the book marked excluded, after them */
function orderChapters(infos: ChapterInfo[]): ChapterInfo[] {
  const out: ChapterInfo[] = [];
  for (const book of BOOKS) {
    const files = infos.filter(i => i.book === book && !isFrontPage(i));
    const order = bookCfg[book].order;
    const inBook = order
      ? order.map(n => files.find(f => f.name === n)).filter((f): f is ChapterInfo => !!f)
      : files.filter(f => /^\d\d-/.test(f.name));
    if (order) for (const n of order) if (!files.some(f => f.name === n)) toast(`${BOOK_YAML[book]} lists ${n}, which doesn't exist`, "error");
    out.push(...inBook, ...infos.filter(i => i.book === book && isFrontPage(i)),
      ...files.filter(f => !inBook.includes(f)).map(f => ({ ...f, excluded: true })));
  }
  return out;
}

/** text of a book.yaml with its `key:` list replaced by items (or added at the end) */
function setYamlList(text: string, key: string, items: string[], comment: string): string {
  const block = `${key}:\n` + items.map(i => `  - ${i}\n`).join("");
  // the key, then its items, indented lines and indented comments (a comment at the margin belongs to the next key)
  const re = new RegExp(`^${key}:[^\n]*\n(?:(?:[ \t]*-[^\n]*|[ \t]+[^\n]*)(?:\n|$))*`, "m");
  if (re.test(text)) return text.replace(re, block);
  return text.replace(/\n*$/, "\n") + `${comment}\n${block}`;
}

let dragged: Chapter | null = null;

/** drag a chapter row onto another one (before or after it), or onto "Not in the book" */
function dragToReorder(row: HTMLElement, ch: Chapter) {
  row.draggable = true;
  const clear = () => row.classList.remove("drop-before", "drop-after");
  row.addEventListener("dragstart", e => {
    dragged = ch;
    e.dataTransfer!.effectAllowed = "move";
    e.dataTransfer!.setData("text/plain", ch.info.file);
    row.classList.add("dragging");
    $("outline").classList.add("dragging-ch");
  });
  row.addEventListener("dragend", () => { dragged = null; row.classList.remove("dragging"); $("outline").classList.remove("dragging-ch"); });
  row.addEventListener("dragover", e => {
    if (!dragged || dragged === ch || dragged.info.book !== ch.info.book) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "move";
    const r = row.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
    row.classList.toggle("drop-before", !after);
    row.classList.toggle("drop-after", after);
  });
  row.addEventListener("dragleave", clear);
  row.addEventListener("drop", e => {
    e.preventDefault();
    const after = row.classList.contains("drop-after");
    clear();
    if (dragged && dragged !== ch) void moveChapter(dragged, ch.info.excluded ? null : ch, after);
  });
}

/** "Not in the book" heading of a book: also where a chapter is dropped to leave it out */
function excludedTitle(book: Book, empty: boolean): HTMLElement {
  const t = document.createElement("div");
  t.className = "excl-title" + (empty ? " empty" : "");
  t.textContent = empty ? "Drop here to leave a chapter out of the book" : "Not in the book";
  t.title = `Files in ${book === "syllabus" ? "chapters/" : "exercises/"} that ${BOOK_YAML[book]} doesn't list: kept, but not built. Drag one up to put it back.`;
  t.addEventListener("dragover", e => {
    if (!dragged || dragged.info.book !== book || dragged.info.excluded) return;
    e.preventDefault(); t.classList.add("drop-on");
  });
  t.addEventListener("dragleave", () => t.classList.remove("drop-on"));
  t.addEventListener("drop", e => { e.preventDefault(); t.classList.remove("drop-on"); if (dragged) void moveChapter(dragged, null, false); });
  return t;
}

/** put ch before/after target in its book, or (target null) out of the book: writes book.yaml and starts again */
async function moveChapter(ch: Chapter, target: Chapter | null, after: boolean) {
  const book = ch.info.book;
  const inBook = chapters.filter(c => c.info.book === book && !isFrontPage(c.info) && !c.info.excluded);
  const order = inBook.filter(c => c !== ch);
  if (target) order.splice(order.indexOf(target) + (after ? 1 : 0), 0, ch);
  if (order.length === inBook.length && order.every((c, i) => c === inBook[i])) return;
  if (!order.length) { toast("A book needs at least one chapter", "error"); return; }
  const title = (c: Chapter) => chapterHeadings(c).find(h => h.level === 1)?.text || c.info.name;
  const what = !target ? `Leave “${title(ch)}” out of the book? The file stays; you can drag it back.`
    : ch.info.excluded ? `Put “${title(ch)}” back in the book, ${after ? "after" : "before"} “${title(target)}”?`
    : `Move “${title(ch)}” ${after ? "after" : "before"} “${title(target)}”?`;
  const ok = await confirmBox(target ? "Move chapter" : "Leave out chapter",
    `${what}\n\nThe order is kept in ${BOOK_YAML[book]} (chapters:); no files are renamed. Section numbers follow the new order; ` +
    `links and review statuses stay (they use the heading ids). Page numbers need a new build.`,
    [{ label: "Cancel", value: "" }, { label: target ? "Move" : "Leave out", value: "ok", primary: true }]);
  if (ok !== "ok") return;
  if (!(await readyToLeave())) return;                              // the editor starts again with the new order
  try {
    const file = BOOK_YAML[book];
    const text = (await host.readFile(file)).replace(/\r\n?/g, "\n");
    await host.writeFile(file, setYamlList(text, "chapters", order.map(c => c.info.name),
      "# The chapters of the book, in order (the course editor writes this list when you drag a chapter in its outline).\n" +
      "# Files in the folder that are not listed are not in the book."));
  } catch (e: any) { toast("Could not save the order: " + (e.message || e), "error"); return; }
  // the last build's pages belong to the old order: don't use them until the next build (refreshPageMap)
  localStorage.setItem(`reordered:${course.root}:${book}`, pageMaps[book].stamp);
  reopen();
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

/** coloured dot with the review status of a heading (click: change it) */
function statusDot(uid: string | undefined): HTMLElement {
  const d = span("sdot", "");
  if (!uid) { d.classList.add("none"); d.title = "No id yet: no review status"; return d; }
  const st = statusOf(uid);
  d.style.setProperty("--c", st.color);
  d.classList.add("role-" + st.role);
  d.title = st.label + " (click to change)";
  d.onclick = e => { e.stopPropagation(); pickStatus(uid, d); };
  return d;
}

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
        const p = hs[i].number ? pagesOf(current!)[hs[i].number!] : undefined;
        if (p !== undefined) { text += `  ·  page ≈ ${p}${pageMaps[curBook()].outdated ? " (before your last edits)" : ""}`; break; }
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
  $("b-links").onclick = () => linkOverview(linkEnv);
  $("b-status").onclick = () => statusSettings(new Set(chapters.flatMap(c => [...uidsOf(c)])));
  $("b-commit").onclick = () => commitDialog(false);
  $("b-publish").onclick = () => publish();

  const menu = $("b-build").parentElement!;
  $("b-build").onclick = e => { e.stopPropagation(); menu.classList.toggle("open"); };
  document.addEventListener("click", () => menu.classList.remove("open"));
  menu.querySelectorAll<HTMLButtonElement>("[data-job]").forEach(b => (b.onclick = () => startJob(b.dataset.job as JobKind)));
  // which book the Build menu builds: follows the open file, can be switched in the menu
  menu.querySelectorAll<HTMLButtonElement>("[data-book]").forEach(b => (b.onclick = e => { e.stopPropagation(); buildBook = b.dataset.book as Book; updateBuildMenu(); }));
  menu.querySelectorAll<HTMLButtonElement>("[data-open]").forEach(b => (b.onclick = () => host.openPath(b.dataset.open!).catch(e => toast(String(e.message || e), "error"))));
  $("b-log").onclick = () => { $("log").hidden = false; };
  $("b-update").onclick = () => installUpdate();
  const cmenu = $("b-course").parentElement!;
  $("b-course").onclick = async e => {
    e.stopPropagation();
    menu.classList.remove("open");
    if (cmenu.classList.toggle("open")) await renderCourseMenu();
  };
  $("m-course").addEventListener("click", e => e.stopPropagation());
  document.addEventListener("click", () => cmenu.classList.remove("open"));
  $("log-close").onclick = () => { $("log").hidden = true; };
  $("log-cancel").onclick = () => { if (shownJob) host.cancel(shownJob); };

  $("source").addEventListener("input", () => { updateTitle(); renderOutlineSoon(); scheduleLive(); });
  $("search").addEventListener("input", () => renderOutline());

  const auto = $<HTMLInputElement>("auto-pages");
  auto.checked = localStorage.getItem("autoPages") === "1";
  auto.onchange = () => {
    localStorage.setItem("autoPages", auto.checked ? "1" : "0");
    if (auto.checked) { for (const b of BOOKS) if (pageMaps[b].outdated) schedulePagination(b); scheduleLive(0); }
  };
  for (const b of document.querySelectorAll<HTMLButtonElement>("#s-breaks button")) b.onclick = () => setBreakStyle(b.dataset.pb as BreakStyle);
  setBreakStyle(breakStyle);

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
    // the syllabus: its paginated web viewer; an exercise: its own PDF
    const path = curBook() === "exercises" ? exercisePdf(current!) : "dist/index.html";
    f.src = new URL(path + "?t=" + encodeURIComponent(pageMaps[curBook()].stamp), new URL(course.assetBase, location.href)).href;
  }
  if (current) showMode();
}

async function refreshPageMap(books: Book[] = BOOKS) {
  for (const book of books) {
    const pm = await host.pageMap(book).catch(() => null);
    // chapters reordered since this build (moveChapter): its pages are of the old order, so show none
    const key = `reordered:${course.root}:${book}`, stale = !!pm && localStorage.getItem(key) === pm.stamp;
    if (!stale) localStorage.removeItem(key);
    pageMaps[book].pages = stale ? {} : pm?.pages || {};
    pageMaps[book].stamp = pm?.stamp || "";
    pageMaps[book].total = stale ? 0 : pm?.total || 0;
    pageBreaks[book] = stale ? [] : (await host.pageBreaks(book).catch(() => null)) || [];
    if (stale) {
      pageMaps[book].outdated = true;
      if ($<HTMLInputElement>("auto-pages").checked) schedulePagination(book);
    }
    // the build has the saved files now: their live layouts are no longer needed, unsaved ones still are
    for (const ch of chapters) if (ch.info.book === book && !isDirty(ch)) live.delete(ch.info.file);
  }
  applyPages(books);
}

/** the last build with the live chapters put in: a live chapter brings its own pages and breaks, and the
 *  chapters after it (syllabus) move by the pages it gained or lost. Exercises: every file is its own PDF. */
function compose(book: Book) {
  const base = pageMaps[book].pages, split = book === "exercises";
  const pages: Record<string, number> = { ...base };
  let breaks = [...pageBreaks[book]];
  const files = chapters.filter(c => c.info.book === book && c.numbered && c.state).map(c => {
    const nums = headings(c.state!.doc, h1Before(c)).map(h => h.number).filter((n): n is string => !!n);
    const known = nums.map(n => base[n]).filter(p => p !== undefined);
    return { c, nums, uids: uidsOf(c), start: known.length ? Math.min(...known) : undefined };
  });
  let delta = 0;
  files.forEach((f, i) => {
    const mine = (b: PageBreak) => f.uids.has(b.heading) || (!b.heading && f.uids.has(b.after));
    const lv = live.get(f.c.info.file);
    const start = split ? 1 : f.start;
    if (lv && start !== undefined) {
      const next = files.slice(i + 1).find(x => x.start !== undefined)?.start ?? pageMaps[book].total + 1;
      const at = (p: number) => start + delta + p - 1;
      for (const n of f.nums) delete pages[n];
      for (const [n, p] of Object.entries(lv.pages)) pages[n] = at(p);
      breaks = breaks.filter(b => !mine(b)).concat(lv.breaks.map(b => ({ ...b, page: at(b.page) })));
      if (!split) delta += lv.count - (next - start);
    } else if (delta) {
      for (const n of f.nums) if (base[n] !== undefined) pages[n] = base[n] + delta;
      breaks = breaks.map(b => mine(b) ? { ...b, page: b.page + delta } : b);
    }
  });
  return { pages, breaks };
}

/** show the page numbers and breaks (compose) in every file and the outline */
function applyPages(books: Book[] = BOOKS) {
  for (const b of books) shown[b] = compose(b);
  for (const ch of chapters) {
    if (!ch.state || !books.includes(ch.info.book)) continue;
    if (ch.numbered) ch.state = ch.state.apply(setNumbering(ch.state, { pages: pagesOf(ch) }));
    ch.state = ch.state.apply(setPageBreaks(ch.state, { breaks: shown[ch.info.book].breaks }));
  }
  if (current?.state && current.mode === "visual") view.updateState(current.state);
  updatePagesStatus();
  renderOutline();
}

// ------------------------------------------------------------------ live pagination of the chapter being edited
let liveTimer = 0, liveBusy = false;
/** lay out the current chapter again a moment after an edit (auto page numbers on) */
function scheduleLive(delay = 700) {
  clearTimeout(liveTimer);
  if (!$<HTMLInputElement>("auto-pages").checked) return;
  liveTimer = window.setTimeout(runLive, delay);
}
async function runLive() {
  const ch = current;
  if (!ch || !ch.numbered) return;
  const book = ch.info.book;
  if (book === "syllabus" && !pageMaps[book].stamp) return;           // no build yet: nothing to shift from
  if (liveBusy) { scheduleLive(400); return; }
  const text = currentMarkdown(ch);
  if (live.get(ch.info.file)?.text === text) return;
  if (!live.has(ch.info.file) && !isDirty(ch)) return;                 // unchanged since the build
  liveBusy = true;
  updatePagesStatus();
  try {
    const t0 = performance.now();
    const lay = await layoutChapter(book, ch.info.file, text, course.assetBase);
    live.set(ch.info.file, { ...lay, text });
    liveMs = Math.round(performance.now() - t0);
    liveError = "";
    console.info(`live pagination ${ch.info.file}: ${liveMs} ms (HTML ${lay.ms.html} ms, paged.js ${lay.ms.layout} ms), ${lay.count} pages`);
    applyPages([book]);
  } catch (e: any) {
    console.warn("live pagination failed", e);
    liveError = String(e?.message || e).split("\n")[0] || "unknown error";
  } finally {
    liveBusy = false;
    updatePagesStatus();
  }
}
let liveMs = 0, liveError = "";

/** page breaks in the text: none (page numbers next to the headings), a dashed line, or a gap between sheets */
function setBreakStyle(style: BreakStyle) {
  breakStyle = style;
  localStorage.setItem("pageBreaks", style);
  for (const b of document.querySelectorAll<HTMLButtonElement>("#s-breaks button")) b.setAttribute("aria-pressed", String(b.dataset.pb === style));
  $("editor").classList.toggle("pb-shown", style !== "none");          // the breaks show the pages: no badges
  for (const ch of chapters) if (ch.state) ch.state = ch.state.apply(setPageBreaks(ch.state, { style }));
  if (current?.state && current.mode === "visual") view.updateState(current.state);
}

function updatePagesStatus() {
  const el = $("s-pages");
  const book = curBook(), pm = pageMaps[book];
  if (liveBusy) { el.innerHTML = '<span class="spin"></span>laying out this chapter…'; return; }
  const cur = current && live.get(current.info.file);
  if (cur) {                                                           // this chapter: live
    const fresh = cur.text === currentMarkdown(current!);
    el.textContent = `pages: live${fresh ? ` · ${(liveMs / 1000).toFixed(1)} s` : " · updating after your edits"}`;
    el.title = `This chapter was laid out in the editor in ${(liveMs / 1000).toFixed(1)} s ` +
      `(HTML ${(cur.ms.html / 1000).toFixed(1)} s, paged.js ${(cur.ms.layout / 1000).toFixed(1)} s); the others come from the last build` +
      (pm.stamp ? ` (${new Date(pm.stamp).toLocaleString()})` : "") + ", moved by the pages this chapter gained or lost.";
    return;
  }
  if (liveError) { el.textContent = "live pagination failed"; el.title = liveError; return; }
  const running = [...jobs.values()].some(j => jobBook(j.kind) === book && paginates(j.kind));
  if (running) { el.innerHTML = '<span class="spin"></span>updating page numbers…'; return; }
  if (!pm.stamp) { el.textContent = `no page numbers yet (Build → ${book === "exercises" ? "PDFs" : "Website"})`; return; }
  const when = new Date(pm.stamp);
  el.textContent = `pages from ${when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` + (pm.outdated ? " · outdated" : "");
  el.title = `Page numbers come from the last pagination (${when.toLocaleString()})`;
}

let paginationTimer = 0;
const paginationWanted = new Set<Book>();
function schedulePagination(book?: Book) {
  if (book) paginationWanted.add(book);
  clearTimeout(paginationTimer);
  paginationTimer = window.setTimeout(() => {
    if ([...jobs.values()].some(j => jobBase(j.kind) !== "check")) { schedulePagination(); return; }
    for (const b of paginationWanted) startJob(jobFor(b, "pages"), true);
    paginationWanted.clear();
  }, 4000);
}

let buildBook: Book = "syllabus";
function updateBuildMenu() {
  const m = $("m-build");
  m.querySelectorAll<HTMLButtonElement>("[data-book]").forEach(b => b.classList.toggle("on", b.dataset.book === buildBook));
  const ex = buildBook === "exercises";
  m.querySelectorAll<HTMLButtonElement>("[data-job]").forEach(b => {
    const base = b.dataset.base || (b.dataset.base = b.dataset.job!);
    b.dataset.job = jobFor(buildBook, base);
    b.hidden = ex && (base === "all" || base === "web");     // the exercises are PDFs only
    b.firstChild!.textContent = ex && base === "pdf" ? "PDFs, one per exercise " : (b.dataset.label || (b.dataset.label = b.firstChild!.textContent!));
    b.querySelector("span")!.textContent = `python build.py ${ex ? "exercises " : ""}${base}`;
  });
  const pdf = m.querySelector<HTMLButtonElement>("[data-open]")!;
  pdf.dataset.open = ex ? "dist-exercises" : syllabusPdf();
  pdf.textContent = ex ? "Open the exercise PDFs folder" : "Open last PDF";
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
    const ex = jobBook(kind) === "exercises" ? "exercises " : "", base = jobBase(kind);
    if (!background) { shownJob = id; $("log-text").textContent = ""; $("log").hidden = false; $("log-title").textContent = `Build log – python build.py ${ex}${base === "pages" ? "web" : base}`; }
    updateJobStatus();
  } catch (e: any) { toast(`Could not start the build: ${e.message || e}`, "error"); }
}

function updateJobStatus() {
  const running = [...jobs.entries()];
  $("s-job").innerHTML = running.length ? `<span class="spin"></span>${running.map(([, j]) => (jobBase(j.kind) === "pages" ? "paginating " : "build " + jobBase(j.kind) + " ") + BOOK_LABEL[jobBook(j.kind)].toLowerCase()).join(", ")}` : "";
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
    const book = jobBook(kind), base = jobBase(kind), label = BOOK_LABEL[book].toLowerCase();
    if (paginates(kind)) {
      if (ok) {
        pageMaps[book].outdated = chapters.some(c => c.info.book === book && isDirty(c));
        await refreshPageMap([book]);
        if (pagesShown) { pagesShown = false; togglePages(); }
      }
    }
    if (base === "pages") {
      if (!ok) toast("Background pagination failed (see Build log)", "error", { label: "Show log", run: () => { shownJob = id; $("log-text").textContent = j?.log || ""; $("log").hidden = false; } });
      return;
    }
    if (!ok) { toast(`build ${base} (${label}) failed (exit ${code})`, "error"); $("log").hidden = false; return; }
    if (book === "exercises" && base === "pdf") toast("Exercise PDFs built", "ok", { label: "Open folder", run: () => host.openPath("dist-exercises") });
    else if (base === "pdf" || base === "all") toast(`PDF built (${label})`, "ok", { label: "Open PDF", run: () => host.openPath(syllabusPdf()) });
    else if (base === "check") toast(/check: OK/.test(j?.log || "") ? "Check: no problems" : "Check found problems (see log)", /check: OK/.test(j?.log || "") ? "ok" : "error");
    else toast(`build ${base} (${label}) finished`, "ok");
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
    toast("Published. If the course has a GitHub Actions workflow, it now builds and deploys the course (a few minutes).", "ok");
  } catch (e: any) { toast("Push failed: " + (e.message || e), "error"); }
  refreshGit();
}

// ------------------------------------------------------------------ switching course
let leaving = false;
/** before leaving this course: unsaved files and running builds */
async function readyToLeave(): Promise<boolean> {
  if (jobs.size) { toast("A build is still running: wait for it or cancel it first", "error"); return false; }
  const dirty = chapters.filter(isDirty);
  if (dirty.length) {
    const c = await confirmBox("Unsaved changes", `${dirty.map(d => d.info.name).join(", ")} ha${dirty.length > 1 ? "ve" : "s"} unsaved changes.`, [
      { label: "Cancel", value: "" }, { label: "Discard", value: "discard" }, { label: "Save all", value: "save", primary: true },
    ]);
    if (!c) return false;
    if (c === "save") await saveAll(true);
  }
  await saveStatusNow().catch(() => {});
  await saveLinksNow().catch(() => {});
  if (current) localStorage.setItem("lastFile:" + course.root, current.info.file);
  return true;
}
/** the new course is set in the host: start the editor again on it */
function reopen() { leaving = true; location.reload(); }

async function renderCourseMenu() {
  const m = $("m-course");
  m.innerHTML = "";
  const label = document.createElement("div");
  label.className = "menu-label";
  label.textContent = "Courses";
  m.append(label);
  const recent = await host.recentCourses().catch(() => [] as { root: string; title: string; exists: boolean }[]);
  if (!recent.some(r => r.root.toLowerCase() === course.root.toLowerCase())) recent.unshift({ root: course.root, title: course.title, exists: true });
  for (const r of recent) {
    const here = r.root.toLowerCase() === course.root.toLowerCase();
    const b = document.createElement("button");
    b.className = "course" + (here ? " on" : "") + (r.exists ? "" : " missing");
    const t = document.createElement("b");
    t.textContent = r.title;
    const p = document.createElement("span");
    p.textContent = "\u200e" + r.root;          // rtl ellipsis keeps the end of the path visible
    b.append(t, p);
    b.title = r.exists ? r.root : `${r.root} (not found)`;
    if (!here) {
      const x = document.createElement("i");
      x.textContent = "✕";
      x.title = "Remove from this list";
      x.onclick = async e => { e.stopPropagation(); await host.forgetCourse(r.root); renderCourseMenu(); };
      b.append(x);
    }
    b.onclick = async () => {
      $("b-course").parentElement!.classList.remove("open");
      if (here) return;
      if (!r.exists) { toast(`${r.root} was not found`, "error"); return; }
      if (!(await readyToLeave())) return;
      try { await host.switchCourse(r.root); reopen(); } catch (e: any) { toast(String(e.message || e), "error"); }
    };
    m.append(b);
  }
  m.append(document.createElement("hr"));
  const open = document.createElement("button");
  open.textContent = "Open course folder…";
  open.title = "A course repository: the folder with book.yaml and chapters/";
  open.onclick = async () => {
    $("b-course").parentElement!.classList.remove("open");
    if (!(await readyToLeave())) return;
    const c = await host.openCourse().catch(() => null);
    if (c && c.root.toLowerCase() !== course.root.toLowerCase()) reopen();
  };
  m.append(open);
  const ver = document.createElement("div");
  ver.className = "menu-label version";
  ver.textContent = "Course Editor " + (await host.appVersion().catch(() => "dev"));
  m.append(ver);
}

// ------------------------------------------------------------------ app updates (installed desktop app only)
async function checkUpdate() {
  const v = await host.checkUpdate().catch(() => null);
  if (!v) return;
  const b = $("b-update");
  if (!b.hidden) return;
  b.hidden = false;
  b.title = `Course Editor ${v} is downloaded: restart to install it`;
  toast(`Course Editor ${v} is ready`, "ok", { label: "Restart now", run: () => installUpdate() });
}
async function installUpdate() {
  if (!(await readyToLeave())) return;
  leaving = true;
  if (!(await host.applyUpdate().catch(() => false))) { leaving = false; toast("Could not install the update; it is installed the next time you start the editor", "error"); }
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
  } else if (ch.state && ch.mode === "visual" && missingUids(ch.state.doc)) {
    const n = missingUids(ch.state.doc);
    b.className = "info";
    b.append(span("", `${n} heading${n > 1 ? "s" : ""} in this file ha${n > 1 ? "ve" : "s"} no id yet, so ${n > 1 ? "they" : "it"} can't get a review status.`));
    const add = document.createElement("button");
    add.textContent = "Add ids to all files";
    add.title = 'Adds {uid="…"} to every heading without one, in every file, and saves the files that have no unsaved changes';
    add.onclick = () => addUids();
    b.append(add);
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
    await saveStatusNow().catch(() => {});
    await saveLinksNow().catch(() => {});
    const dirty = chapters.filter(isDirty);
    if (!dirty.length) return host.confirmClose(true);
    const c = await confirmBox("Unsaved changes", `${dirty.map(d => d.info.name).join(", ")} ha${dirty.length > 1 ? "ve" : "s"} unsaved changes.`, [
      { label: "Cancel", value: "" }, { label: "Discard", value: "discard" }, { label: "Save all", value: "save", primary: true },
    ]);
    if (!c) return host.confirmClose(false);
    if (c === "save") await saveAll(true);
    host.confirmClose(true);
  });
  window.addEventListener("beforeunload", e => { if (!leaving && !inDesktop && chapters.some(isDirty)) e.preventDefault(); });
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
  await loadBookConfig();
  course.chapters = orderChapters(course.chapters);
  await loadHighlightConfig().catch(e => toast(String(e.message || e), "error"));
  await loadStatus().catch(e => toast(String(e.message || e), "error"));
  pillCtx.open = pickStatus;
  onStatusChange(statusChanged);
  await loadLinks().catch(e => toast(String(e.message || e), "error"));
  onLinksChange(statusChanged);
  setLinkLabels(uid => headingLabel(uid) || "");
  linkCtx.label = headingLabel;
  linkCtx.goto = gotoUid;
  linkCtx.edit = uid => pickTheory(linkEnv, uid);
  setTitleLookup(uid => {
    const ch = chapterOfUid(uid);
    const h = ch && chapterHeadings(ch).find(x => x.uid === uid);
    return h ? `${ch!.info.name.replace(/\.md$/, "")} › ${h.number ? h.number + " " : ""}${h.text}` : "";
  });
  $("outline").textContent = "Loading chapters…";
  const loaded = await Promise.all(course.chapters.map(info => loadChapter(info)));
  chapters.push(...loaded);
  // states were created before all chapters were known: recompute numbering offsets
  for (const ch of chapters) if (ch.state && ch.numbered) ch.state = ch.state.apply(setNumbering(ch.state, { h1Before: h1Before(ch) }));
  // link lines name headings in other files: draw them again now that every file is loaded
  for (const ch of chapters) if (ch.state) ch.state = ch.state.apply(refreshLinks(ch.state));
  await refreshPageMap();
  updatePagesStatus();
  const last = localStorage.getItem("lastFile:" + course.root);
  await openChapter(chapters.find(ch => ch.info.file === last) || chapters[0]);
  window.addEventListener("beforeunload", () => { if (current) localStorage.setItem("lastFile:" + course.root, current.info.file); });
  setInterval(() => { if (current) localStorage.setItem("lastFile:" + course.root, current.info.file); }, 5000);
  refreshGit();
  setInterval(refreshGit, 60000);
  if (inDesktop) { setTimeout(checkUpdate, 5000); setInterval(checkUpdate, 4 * 3600 * 1000); }
  const broken = chapters.filter(c => c.error);
  if (broken.length) toast(`${broken.length} file(s) open in source mode only: ${broken.map(b => b.info.name).join(", ")}`, "error");
}

start().catch(e => {
  document.body.innerHTML = `<pre style="padding:20px;color:#a00;white-space:pre-wrap">Could not start the editor:\n${e.stack || e}</pre>`;
});
