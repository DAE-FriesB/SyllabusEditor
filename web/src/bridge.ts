// RPC to the host. In the desktop app that is the WPF window (WebView2 postMessage);
// under `npm run dev` it is the Vite dev server (vite.config.ts), so the UI can be tested in a browser.

export type Book = "syllabus" | "exercises";
export interface ChapterInfo { file: string; name: string; book: Book; excluded?: boolean }   // excluded: not in book.yaml `chapters:` (set by the editor)
export interface CourseInfo {
  root: string;
  title: string;
  assetBase: string;          // URL that serves the course root (images, diagrams, dist/)
  chapters: ChapterInfo[];    // chapters/NN-*.md + frontpage.md, then exercises/NN-*.md + exercises/frontpage.md
  git: boolean;
}
export interface GitFile { path: string; status: string }
export interface GitStatus { branch: string; ahead: number; behind: number; files: GitFile[]; error?: string }
export interface PageMap { stamp: string; pages: Record<string, number>; total: number }
/** where a page starts: after the heading `after` (uid), at the heading `heading`, at the image `img`
 *  or at the text whose letters/digits (lowercase) begin with `text` */
export interface PageBreak { page: number; after: string; heading: string; text: string; img: string }
type BaseJob = "draft" | "web" | "pdf" | "all" | "check" | "pages";
/** "all" etc. build the syllabus, "ex-all" etc. the exercises (python build.py exercises all) */
export type JobKind = BaseJob | `ex-${BaseJob}`;

type Pending = { resolve: (v: any) => void; reject: (e: any) => void };
const pending = new Map<number, Pending>();
let nextId = 1;
const listeners = new Map<string, Set<(data: any) => void>>();

const webview: any = (window as any).chrome?.webview;
export const inDesktop = !!webview;

if (webview) {
  webview.addEventListener("message", (e: MessageEvent) => {
    const m = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
    if (m.id !== undefined && pending.has(m.id)) {
      const p = pending.get(m.id)!; pending.delete(m.id);
      m.error !== undefined ? p.reject(new Error(m.error)) : p.resolve(m.result);
    } else if (m.event) emit(m.event, m.data);
  });
} else {
  // dev: server-sent events for host events
  const es = new EventSource("/__events");
  es.onmessage = e => { const m = JSON.parse(e.data); emit(m.event, m.data); };
}

function emit(event: string, data: any) { listeners.get(event)?.forEach(f => f(data)); }

export function on(event: string, f: (data: any) => void): () => void {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event)!.add(f);
  return () => listeners.get(event)!.delete(f);
}

export async function call<T = any>(method: string, params: any = {}): Promise<T> {
  if (webview) {
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      webview.postMessage(JSON.stringify({ id, method, params }));
    });
  }
  const r = await fetch("/__rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method, params }) });
  const j = await r.json();
  if (j.error !== undefined) throw new Error(j.error);
  return j.result as T;
}

// ------------------------------------------------------------------ typed API
export const host = {
  course: () => call<CourseInfo | null>("course"),
  openCourse: () => call<CourseInfo | null>("openCourse"),
  appVersion: () => call<string>("appVersion"),
  checkUpdate: () => call<string | null>("checkUpdate"),
  applyUpdate: () => call<boolean>("applyUpdate"),
  recentCourses: () => call<{ root: string; title: string; exists: boolean }[]>("recentCourses"),
  switchCourse: (root: string) => call<CourseInfo>("switchCourse", { root }),
  forgetCourse: (root: string) => call<void>("forgetCourse", { root }),
  readFile: (file: string) => call<string>("readFile", { file }),
  writeFile: (file: string, text: string) => call<void>("writeFile", { file, text }),
  /** pandoc JSON AST of a Markdown string */
  parse: (markdown: string) => call<string>("parse", { markdown }),
  /** pandoc HTML of a Markdown snippet (for tables and other regions) */
  render: (markdown: string) => call<string>("render", { markdown }),
  gitStatus: () => call<GitStatus>("gitStatus"),
  gitDiff: (file: string) => call<string>("gitDiff", { file }),
  gitCommit: (message: string, files: string[]) => call<string>("gitCommit", { message, files }),
  gitPush: () => call<string>("gitPush"),
  gitPull: () => call<string>("gitPull"),
  run: (kind: JobKind) => call<number>("run", { kind }),
  cancel: (job: number) => call<void>("cancel", { job }),
  pageMap: (book: Book) => call<PageMap | null>("pageMap", { book }),
  pageBreaks: (book: Book) => call<PageBreak[] | null>("pageBreaks", { book }),
  /** build.py chapter-preview: the print HTML of one chapter (its unsaved text); returns its path in the course */
  chapterPreview: (book: Book, file: string, text: string) => call<string>("chapterPreview", { book, file, text }),
  openPath: (file: string) => call<void>("openPath", { file }),
  saveImage: (name: string, base64: string) => call<string>("saveImage", { name, base64 }),
  pickImage: () => call<string | null>("pickImage"),
  listDiagrams: () => call<string[]>("listDiagrams"),
  confirmClose: (ok: boolean) => call<void>("confirmClose", { ok }),
};
