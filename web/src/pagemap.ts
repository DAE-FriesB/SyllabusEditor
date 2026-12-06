// Page numbers per section, read from the paginated web viewer (dist/index.html written by build.py web).
// Headings carry data-number="3.2.1" (pandoc --number-sections); pages are .pagedjs_page with data-page-number.
// The same logic exists in C# (host/PageMap.cs).
export function parsePageMap(html: string, stamp: string) {
  const pages: Record<string, number> = {};
  let page = 0, total = 0;
  const re = /data-page-number="(\d+)"|<h[1-6][^>]*\sdata-number="([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[1]) { page = +m[1]; total = Math.max(total, page); }
    else if (m[2] && !(m[2] in pages)) pages[m[2]] = page;
  }
  return { stamp, pages, total };
}
