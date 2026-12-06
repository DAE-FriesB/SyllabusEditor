// Node views: how images, divs (note/callout/caption/diagram), tables (regions), raw blocks and
// code blocks look and behave in the editor.
import type { Node as PMNode } from "prosemirror-model";
import type { EditorView, NodeView } from "prosemirror-view";
import { NodeSelection } from "prosemirror-state";
import { editField, editSource } from "../ui/dialogs";

export const ctx = {
  assetBase: "",                 // URL serving the course root
  fileDir: "chapters/",          // folder of the file being edited, relative to the course root
  render: async (_md: string) => "",
};

/** resolve a path as written in the chapter (../assets/...) to a URL */
export function assetUrl(src: string): string {
  if (/^[a-z]+:/i.test(src) || src.startsWith("//")) return src;
  const base = new URL(ctx.fileDir, new URL(ctx.assetBase, location.href));
  return new URL(src, base).href;
}

const kv = (n: PMNode, key: string) => (n.attrs.kv as [string, string][]).find(([k]) => k === key)?.[1];
const setKv = (list: [string, string][], key: string, value: string) => {
  const out = list.filter(([k]) => k !== key);
  if (value) out.push([key, value]);
  return out;
};
const el = (tag: string, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

function updateAttrs(view: EditorView, getPos: () => number | undefined, attrs: Record<string, any>) {
  const pos = getPos();
  if (pos === undefined) return;
  const node = view.state.doc.nodeAt(pos)!;
  view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs }));
}

// ------------------------------------------------------------------ image
class ImageView implements NodeView {
  dom: HTMLElement;
  img: HTMLImageElement;
  constructor(private node: PMNode, private view: EditorView, private getPos: () => number | undefined) {
    this.dom = el("span", "img-wrap");
    this.img = document.createElement("img");
    this.dom.appendChild(this.img);
    this.dom.addEventListener("dblclick", () => this.edit());
    this.render();
  }
  render() {
    const a = this.node.attrs;
    this.img.src = assetUrl(a.src);
    this.img.alt = a.alt;
    this.img.title = `${a.alt || "(no alt text)"}\n${a.src}\nDouble-click to edit`;
    const w = kv(this.node, "width");
    this.img.style.width = w || "";
    this.img.onerror = () => this.dom.classList.add("broken");
    this.img.onload = () => this.dom.classList.remove("broken");
  }
  async edit() {
    const a = this.node.attrs;
    const r = await editField("Image", [
      { key: "alt", label: "Alt text", value: a.alt },
      { key: "width", label: "Width (e.g. 60%, 4in)", value: kv(this.node, "width") || "" },
      { key: "src", label: "File", value: a.src },
    ]);
    if (!r) return;
    updateAttrs(this.view, this.getPos, { alt: r.alt, src: r.src, kv: setKv(a.kv, "width", r.width) });
  }
  update(n: PMNode) {
    if (n.type !== this.node.type) return false;
    this.node = n; this.render(); return true;
  }
  selectNode() { this.dom.classList.add("selected"); }
  deselectNode() { this.dom.classList.remove("selected"); }
}

// ------------------------------------------------------------------ fenced divs
const DIV_LABELS: Record<string, string> = { note: "Note", callout: "Callout", caption: "Caption", diagram: "Diagram" };

class DivView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  constructor(private node: PMNode) {
    this.dom = el("div");
    const label = el("span", "div-label");
    label.contentEditable = "false";
    this.dom.appendChild(label);
    this.contentDOM = el("div", "div-body");
    this.dom.appendChild(this.contentDOM);
    this.render();
  }
  render() {
    const cls = this.node.attrs.classes as string[];
    this.dom.className = ["pd-div", ...cls].join(" ");
    if (this.node.attrs.id) this.dom.id = this.node.attrs.id;
    const kind = cls.map(c => DIV_LABELS[c] || c).join(" ") || "div";
    (this.dom.firstChild as HTMLElement).textContent = kind;
  }
  update(n: PMNode) {
    if (n.type !== this.node.type || (n.attrs.classes as string[]).includes("diagram")) return false;
    this.node = n; this.render(); return true;
  }
}

class DiagramView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private box: HTMLElement;
  private frame: HTMLIFrameElement;
  private shownName = "";
  constructor(private node: PMNode, private view: EditorView, private getPos: () => number | undefined) {
    this.dom = el("div", "diagram");
    this.box = el("div", "diagram-box");
    this.box.contentEditable = "false";
    this.frame = document.createElement("iframe");
    this.frame.className = "diagram-frame";
    this.frame.loading = "lazy";
    this.box.appendChild(this.frame);
    const bar = el("div", "diagram-bar");
    const name = el("span", "diagram-name");
    const btn = el("button", "mini", "Settings");
    btn.onclick = e => { e.preventDefault(); this.edit(); };
    const open = el("button", "mini", "Open");
    open.onclick = e => { e.preventDefault(); window.open(this.src(), "_blank"); };
    bar.append(name, open, btn);
    this.box.appendChild(bar);
    this.contentDOM = el("div", "diagram-caption");
    this.dom.append(this.box, this.contentDOM);
    this.render();
  }
  src() { return new URL("assets/diagrams/" + (kv(this.node, "name") || "") + "/index.html", new URL(ctx.assetBase, location.href)).href; }
  render() {
    const name = kv(this.node, "name") || "?";
    this.box.style.height = (kv(this.node, "height") || "480") + "px";
    (this.box.querySelector(".diagram-name") as HTMLElement).textContent = "diagram: " + name;
    if (this.shownName !== name) { this.frame.src = this.src(); this.shownName = name; }
  }
  async edit() {
    const r = await editField("Diagram", [
      { key: "name", label: "Folder in assets/diagrams", value: kv(this.node, "name") || "" },
      { key: "height", label: "Height (px)", value: kv(this.node, "height") || "480" },
      { key: "alt", label: "Alt text (PDF image)", value: kv(this.node, "alt") || "" },
    ]);
    if (!r) return;
    let list = this.node.attrs.kv as [string, string][];
    for (const k of ["name", "height", "alt"]) list = setKv(list, k, r[k]);
    // keep name, height first like the build's own snippets
    const order = ["name", "height", "alt"];
    list.sort((a, b) => (order.indexOf(a[0]) + 1 || 99) - (order.indexOf(b[0]) + 1 || 99));
    updateAttrs(this.view, this.getPos, { kv: list });
  }
  update(n: PMNode) {
    if (n.type !== this.node.type || !(n.attrs.classes as string[]).includes("diagram")) return false;
    this.node = n; this.render(); return true;
  }
  stopEvent(e: Event) { return this.box.contains(e.target as Node); }
  ignoreMutation(m: MutationRecord | { type: "selection"; target: Node }) { return this.box.contains(m.target as Node); }
}

// ------------------------------------------------------------------ regions (tables) and raw blocks
const renderCache = new Map<string, Promise<string>>();
function renderMd(md: string) {
  if (!renderCache.has(md)) renderCache.set(md, ctx.render(md).catch(e => `<pre class="render-error">${String(e)}</pre>`));
  return renderCache.get(md)!;
}

class RegionView implements NodeView {
  dom: HTMLElement;
  private body: HTMLElement;
  constructor(private node: PMNode, private view: EditorView, private getPos: () => number | undefined) {
    this.dom = el("div", "region");
    this.dom.contentEditable = "false";
    const bar = el("div", "region-bar");
    const label = el("span", "region-label", node.attrs.kind === "table" ? "table" : node.attrs.kind === "html" ? "HTML table" : node.attrs.kind);
    const btn = el("button", "mini", "Edit source");
    btn.onclick = e => { e.preventDefault(); this.edit(); };
    bar.append(label, btn);
    this.body = el("div", "region-body");
    this.dom.append(bar, this.body);
    this.dom.addEventListener("dblclick", () => this.edit());
    this.render();
  }
  async render() {
    const md = this.node.attrs.markdown as string;
    this.body.innerHTML = "";
    const pre = el("pre", "region-src", md);
    this.body.appendChild(pre);
    const html = await renderMd(md);
    if (this.node.attrs.markdown !== md) return;
    this.body.innerHTML = html;
    this.body.querySelectorAll("img").forEach(i => i.setAttribute("src", assetUrl(i.getAttribute("src") || "")));
  }
  async edit() {
    const md = await editSource(this.node.attrs.kind === "table" ? "Table (Markdown pipe table)" : "HTML table (Markdown/HTML source)", this.node.attrs.markdown);
    if (md === null) return;
    updateAttrs(this.view, this.getPos, { markdown: md.replace(/\s+$/, "") });
  }
  update(n: PMNode) {
    if (n.type !== this.node.type) return false;
    const changed = n.attrs.markdown !== this.node.attrs.markdown;
    this.node = n;
    if (changed) this.render();
    return true;
  }
  selectNode() { this.dom.classList.add("selected"); }
  deselectNode() { this.dom.classList.remove("selected"); }
  stopEvent(e: Event) { return e.type !== "mousedown" && e.type !== "dragstart"; }
  ignoreMutation() { return true; }
}

class RawBlockView implements NodeView {
  dom: HTMLElement;
  constructor(private node: PMNode, private view: EditorView, private getPos: () => number | undefined) {
    this.dom = el("div");
    this.dom.contentEditable = "false";
    this.dom.addEventListener("dblclick", () => this.edit());
    this.render();
  }
  render() {
    const t = this.node.attrs.text as string;
    if (t.trim() === "<!-- -->") {
      this.dom.className = "raw-sep";
      this.dom.title = "List separator (<!-- -->): keeps the lists above and below apart";
      this.dom.textContent = "";
    } else {
      this.dom.className = "raw-block";
      this.dom.textContent = t;
      this.dom.title = `Raw ${this.node.attrs.format}: double-click to edit`;
    }
  }
  async edit() {
    const t = await editSource(`Raw ${this.node.attrs.format}`, this.node.attrs.text);
    if (t !== null) updateAttrs(this.view, this.getPos, { text: t });
  }
  update(n: PMNode) {
    if (n.type !== this.node.type) return false;
    this.node = n; this.render(); return true;
  }
  selectNode() { this.dom.classList.add("selected"); }
  deselectNode() { this.dom.classList.remove("selected"); }
}

class CodeBlockView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private label: HTMLElement;
  constructor(private node: PMNode, private view: EditorView, private getPos: () => number | undefined) {
    this.dom = el("div", "sourceCode");
    const pre = el("pre", "sourceCode");
    this.contentDOM = el("code");
    pre.appendChild(this.contentDOM);
    this.label = el("span", "code-lang");
    this.label.contentEditable = "false";
    this.label.title = "Language (click to change)";
    this.label.addEventListener("mousedown", e => { e.preventDefault(); this.edit(); });
    this.dom.append(pre, this.label);
    this.render();
  }
  render() { this.label.textContent = this.node.attrs.lang || "plain"; }
  async edit() {
    const r = await editField("Code block", [{ key: "lang", label: "Language (csharp, sql, json, bash, ... or empty)", value: this.node.attrs.lang }]);
    if (r) updateAttrs(this.view, this.getPos, { lang: r.lang.trim() });
  }
  update(n: PMNode) {
    if (n.type !== this.node.type) return false;
    this.node = n; this.render(); return true;
  }
  ignoreMutation(m: MutationRecord | { type: "selection"; target: Node }) { return this.label.contains(m.target as Node); }
}

export const nodeViews = {
  image: (n: PMNode, v: EditorView, g: () => number | undefined) => new ImageView(n, v, g),
  div: (n: PMNode, v: EditorView, g: () => number | undefined) =>
    (n.attrs.classes as string[]).includes("diagram") ? new DiagramView(n, v, g) : new DivView(n),
  region: (n: PMNode, v: EditorView, g: () => number | undefined) => new RegionView(n, v, g),
  raw_block: (n: PMNode, v: EditorView, g: () => number | undefined) => new RawBlockView(n, v, g),
  code_block: (n: PMNode, v: EditorView, g: () => number | undefined) => new CodeBlockView(n, v, g),
};

/** select a node (used after inserting atoms) */
export const selectNodeAt = (view: EditorView, pos: number) => view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
