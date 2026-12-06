// Load the course's own stylesheets (fonts.css, book.css, print.css) and scope them to the editor page,
// so the editor shows exactly the PDF look and follows any change to the course CSS.

function scope(css: string, sel: string): string {
  // @page rules (with nested margin boxes) and @import do not belong in a nested block
  css = css.replace(/@page[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/g, "").replace(/@import[^;]+;/g, "");
  // media queries for small screens are about the web layout, not the page
  css = css.replace(/@media[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/g, "");
  // the page root takes the rules written for the document root
  css = css.replace(/(^|[},;\s])(:root|html,\s*body|body\.print|\.pagedjs_pages|body\.print main|html|body)(?=\s*[{,])/g, "$1&");
  return `${sel} {\n${css}\n}`;
}

export async function loadBookStyles(assetBase: string) {
  const base = new URL(assetBase, location.href);
  // fonts.css is @font-face + variables: load it as is, relative URLs resolve against the course
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL("assets/css/fonts.css", base).href;
  document.head.appendChild(link);

  const parts: string[] = [];
  for (const f of ["book.css", "print.css"]) {
    try {
      const r = await fetch(new URL("assets/css/" + f, base).href);
      if (r.ok) parts.push(scope(await r.text(), "#editor .ProseMirror"));
    } catch { /* missing stylesheet: editor.css fallbacks still apply */ }
  }
  // the exercises' colours (orange), only on exercise pages
  try {
    const r = await fetch(new URL("assets/css/exercises.css", base).href);
    if (r.ok) parts.push(scope(await r.text(), "#editor.book-exercises .ProseMirror"));
  } catch { /* no exercises theme */ }
  let style = document.getElementById("book-css") as HTMLStyleElement | null;
  if (!style) { style = document.createElement("style"); style.id = "book-css"; document.head.appendChild(style); }
  // in a cascade layer, so editor.css (unlayered) always wins for editor-only affordances
  style.textContent = `@layer book {\n${parts.join("\n")}\n}`;
}
