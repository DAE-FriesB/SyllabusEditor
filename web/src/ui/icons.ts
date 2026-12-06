// Toolbar icons: 24x24 stroke icons, drawn in the current text colour.
// In the HTML: <button data-icon="save">; applyIcons() puts the SVG in front of any label.
const P: Record<string, string> = {
  save: '<path d="M5 3h11l4 4v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 1-2z"/><path d="M8 3v5h7V3"/><path d="M8 21v-7h8v7"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7z" stroke-width="2.6"/><path d="M7 12h7a3.5 3.5 0 0 1 0 7H7z" stroke-width="2.6"/>',
  italic: '<path d="M18 5h-8M14 19H6M15 5 9 19"/>',
  code: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  clear: '<path d="M4 7V4h16v3"/><path d="M13 4 8 20"/><path d="M5 20h6"/><path d="m15 15 5 5M20 15l-5 5"/>',
  ul: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1.2" fill="currentColor" stroke="none"/>',
  ol: '<path d="M10 6h10M10 12h10M10 18h10"/><path d="M4 4h1.5v5"/><path d="M3.5 9H6"/><path d="M6.5 20h-3c0-1.2 3-2.2 3-3.5a1.5 1.5 0 0 0-3-.3"/>',
  outdent: '<path d="m7 8-4 4 4 4"/><path d="M21 6H11M21 12H11M21 18H11"/>',
  indent: '<path d="m3 8 4 4-4 4"/><path d="M21 6H11M21 12H11M21 18H11"/>',
  note: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M12 11v5"/><path d="M12 8h.01" stroke-width="2.6"/>',
  callout: '<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v4"/><path d="M12 14h.01" stroke-width="2.6"/>',
  caption: '<rect x="3" y="3" width="18" height="12" rx="2"/><path d="m3 12 5-4 4 3 3-2 6 4"/><path d="M6 20h12"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2.5"/><circle cx="9" cy="9" r="2"/><path d="m21 15-4-4L6 21"/>',
  diagram: '<rect x="3" y="3" width="8" height="6" rx="1.5"/><rect x="13" y="15" width="8" height="6" rx="1.5"/><path d="M7 9v7a2 2 0 0 0 2 2h4"/>',
  table: '<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M3 9h18M3 15h18M9 3v18"/>',
  hr: '<path d="M3 12h18"/><path d="M7 6h10M7 18h10" opacity=".45"/>',
  source: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="m10 13-2 2 2 2M14 13l2 2-2 2"/>',
  status: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="m3 6 1.5 1.5L7 5"/><path d="m3 12 1.5 1.5L7 11"/><circle cx="5" cy="18" r="1.6"/>',
  download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  bridge: '<rect x="2.5" y="5" width="7" height="14" rx="1.5"/><rect x="14.5" y="5" width="7" height="14" rx="1.5"/><path d="M9.5 10h5M9.5 14h5"/><path d="m13 8 1.5 2-1.5 2"/>',
  pages: '<path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/>',
  build: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>',
  commit: '<circle cx="12" cy="12" r="3.5"/><path d="M3 12h5.5M15.5 12H21"/>',
  publish: '<path d="M12 13v8"/><path d="m8 17 4-4 4 4"/><path d="M20 16.6A5 5 0 0 0 18 7h-1.3A8 8 0 1 0 4 15.3"/>',
  branch: '<path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  pdf: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  log: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
};

export function icon(name: string, cls = "ic"): string {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ""}</svg>`;
}

/** Fills every [data-icon] element: the icon first, then its existing text (wrapped in .lbl). */
export function applyIcons(root: ParentNode = document) {
  for (const el of root.querySelectorAll<HTMLElement>("[data-icon]")) {
    const label = el.innerHTML.trim();
    el.innerHTML = icon(el.dataset.icon!) + (label ? `<span class="lbl">${label}</span>` : "");
    if (el.dataset.chevron !== undefined) el.insertAdjacentHTML("beforeend", icon("chevron", "ic chev"));
  }
}
