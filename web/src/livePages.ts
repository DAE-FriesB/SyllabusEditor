// Live pagination of ONE chapter, inside the editor: build.py chapter-preview turns the chapter's (unsaved) text
// into the same print HTML as the book build, and paged.js lays it out in a hidden frame — the editor is
// Chromium, like the build's headless browser, so the pages come out the same. Every chapter starts on a new
// page, so a chapter's pages don't depend on the others: the chapters after it only shift (main.ts).
// Takes about a second instead of a full build; the full build is still what makes the PDF and the web viewer.
import { host, type Book, type PageBreak } from "./bridge";

/** one chapter laid out on its own: pages counted from 1 */
export interface ChapterLayout {
  count: number;                       // pages of the chapter
  pages: Record<string, number>;       // section number -> page (as data-number in the HTML)
  breaks: PageBreak[];                 // where every page starts (as build.py's PAGE_BREAKS_JS)
  ms: { html: number; layout: number };  // time to make the HTML (pandoc), and for paged.js in the frame
}

let queue: Promise<unknown> = Promise.resolve();

/** lay out one chapter; layouts run one at a time (they share <dist>/.chapter-preview.html) */
export function layoutChapter(book: Book, file: string, text: string, assetBase: string): Promise<ChapterLayout> {
  const run = queue.then(() => layout(book, file, text, assetBase));
  queue = run.catch(() => undefined);
  return run;
}

async function layout(book: Book, file: string, text: string, assetBase: string): Promise<ChapterLayout> {
  const t0 = performance.now();
  const path = await host.chapterPreview(book, file, text);
  const t1 = performance.now();
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  // invisible but in the window, so the browser keeps rendering it at full speed (paged.js measures the layout;
  // frames far off screen can be throttled); the size of the build's browser window
  frame.style.cssText = "position:fixed;left:0;top:0;width:1000px;height:1200px;border:0;opacity:0;pointer-events:none;z-index:-1";
  frame.src = new URL(path + "?t=" + Date.now(), new URL(assetBase, location.href)).href;
  document.body.append(frame);
  try {
    const win = await new Promise<Window & { __pagedDone?: number }>((res, rej) => {
      const t0 = Date.now();
      const poll = () => {
        const w = frame.contentWindow as (Window & { __pagedDone?: number }) | null;
        if (w && w.__pagedDone !== undefined) return res(w);
        if (Date.now() - t0 > 60000) return rej(new Error("pagination took too long"));
        setTimeout(poll, 80);
      };
      poll();
    });
    return { ...read(win.document), ms: { html: Math.round(t1 - t0), layout: Math.round(performance.now() - t1) } };
  } finally {
    frame.remove();
  }
}

/** pages of the headings and the page starts, from paged.js's .pagedjs_page elements */
function read(doc: Document): Omit<ChapterLayout, "ms"> {
  const pages: Record<string, number> = {};
  const breaks: PageBreak[] = [];
  let after = "";
  // syllabus: build.py puts an empty first page before the chapter (it never starts on the cover page)
  const all = [...doc.querySelectorAll(".pagedjs_page")].filter(pg => !pg.querySelector(".chapter-preview-spacer"));
  all.forEach((pg, i) => {
    pg.querySelectorAll("h1[data-number], h2[data-number], h3[data-number], h4[data-number], h5[data-number], h6[data-number]")
      .forEach(h => { const n = h.getAttribute("data-number")!; if (!(n in pages)) pages[n] = i + 1; });
    // the same as PAGE_BREAKS_JS in build.py (keep them in step)
    const content = pg.querySelector(".pagedjs_page_content");
    if (!content) return;
    const w = doc.createTreeWalker(content, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    const rec: PageBreak = { page: i + 1, after, heading: "", text: "", img: "" };
    let n: Node | null, text = "";
    while ((n = w.nextNode())) {
      if (n.nodeType === 1) {
        const e = n as Element;
        if (!text && e.matches("[data-uid]")) { rec.heading = e.getAttribute("data-uid")!; break; }
        if (!text && e.tagName === "IMG") { rec.img = (e.getAttribute("src") || "").split("?")[0]; break; }
        continue;
      }
      if (n.parentElement?.closest(".header-section-number")) continue;
      text += (n.textContent || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
      if (text.length >= 40) break;
    }
    rec.text = rec.heading || rec.img ? "" : text.slice(0, 40);
    if (rec.heading || rec.img || rec.text) breaks.push(rec);
    content.querySelectorAll("[data-uid]").forEach(h => { after = h.getAttribute("data-uid")!; });
  });
  return { count: all.length, pages, breaks };
}
