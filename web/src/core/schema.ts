// ProseMirror schema that mirrors the subset of the pandoc AST used by the course.
// Anything pandoc can express but the editor does not model as editable structure is kept
// losslessly as an opaque "region" (Markdown source) or raw block/inline.
import { Schema, type NodeSpec, type MarkSpec, type Attrs } from "prosemirror-model";

/** pandoc attributes: (id, classes, key-values) */
export interface PAttr { id: string; classes: string[]; kv: [string, string][] }
export const emptyAttr = (): PAttr => ({ id: "", classes: [], kv: [] });

const attrSpec = { id: { default: "" }, classes: { default: [] as string[] }, kv: { default: [] as [string, string][] } };

function domAttrs(a: Attrs, extraClass?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (a.id) out.id = a.id;
  const cls = [...(a.classes as string[]), ...(extraClass ? [extraClass] : [])];
  if (cls.length) out.class = cls.join(" ");
  return out;
}

const nodes: Record<string, NodeSpec> = {
  doc: { content: "block+" },

  paragraph: {
    content: "inline*", group: "block",
    parseDOM: [{ tag: "p" }],
    toDOM: () => ["p", 0],
  },

  heading: {
    content: "inline*", group: "block", defining: true,
    attrs: { level: { default: 1 }, ...attrSpec },
    parseDOM: [1, 2, 3, 4, 5, 6].map(l => ({ tag: "h" + l, attrs: { level: l } })),
    toDOM: n => ["h" + n.attrs.level, domAttrs(n.attrs), 0],
  },

  code_block: {
    content: "text*", marks: "", group: "block", code: true, defining: true,
    attrs: { lang: { default: "" }, ...attrSpec },
    parseDOM: [{ tag: "pre", preserveWhitespace: "full" }],
    toDOM: n => ["pre", { "data-lang": n.attrs.lang }, ["code", 0]],
  },

  blockquote: {
    content: "block+", group: "block", defining: true,
    parseDOM: [{ tag: "blockquote" }],
    toDOM: () => ["blockquote", 0],
  },

  horizontal_rule: {
    group: "block",
    parseDOM: [{ tag: "hr" }],
    toDOM: () => ["hr"],
  },

  bullet_list: {
    content: "list_item+", group: "block",
    attrs: { tight: { default: true } },
    parseDOM: [{ tag: "ul" }],
    toDOM: n => ["ul", { class: n.attrs.tight ? "tight" : "loose" }, 0],
  },

  ordered_list: {
    content: "list_item+", group: "block",
    attrs: { tight: { default: true }, start: { default: 1 }, style: { default: "Decimal" }, delim: { default: "Period" } },
    parseDOM: [{ tag: "ol", getAttrs: d => ({ start: +((d as HTMLElement).getAttribute("start") || 1) }) }],
    toDOM: n => ["ol", { start: String(n.attrs.start), class: n.attrs.tight ? "tight" : "loose", "data-style": n.attrs.style }, 0],
  },

  list_item: {
    content: "block+", defining: true,
    parseDOM: [{ tag: "li" }],
    toDOM: () => ["li", 0],
  },

  /** pandoc fenced div  ::: {#id .class key=val}  (note, callout, caption, diagram, ...) */
  div: {
    content: "block+", group: "block", defining: true,
    attrs: { ...attrSpec },
    parseDOM: [{ tag: "div.pd-div" }],
    toDOM: n => ["div", domAttrs(n.attrs, "pd-div"), 0],
  },

  /** raw block passed through verbatim (e.g. <!-- --> separators, HTML) */
  raw_block: {
    group: "block", atom: true, selectable: true,
    attrs: { format: { default: "html" }, text: { default: "" } },
    toDOM: n => ["pre", { class: "raw-block" }, n.attrs.text],
  },

  /** opaque region: Markdown source of something the visual editor does not edit structurally
   *  (an HTML table with Markdown inside, a pipe table, ...). Rendered with pandoc, edited as source. */
  region: {
    group: "block", atom: true, selectable: true,
    attrs: { kind: { default: "html" }, markdown: { default: "" } },
    toDOM: n => ["pre", { class: "region" }, n.attrs.markdown],
  },

  text: { group: "inline" },

  image: {
    inline: true, group: "inline", atom: true, draggable: true,
    attrs: { src: { default: "" }, alt: { default: "" }, title: { default: "" }, ...attrSpec },
    parseDOM: [{ tag: "img[src]", getAttrs: d => ({ src: (d as HTMLElement).getAttribute("src"), alt: (d as HTMLElement).getAttribute("alt") || "" }) }],
    toDOM: n => ["img", { src: n.attrs.src, alt: n.attrs.alt }],
  },

  hard_break: {
    inline: true, group: "inline", selectable: false,
    parseDOM: [{ tag: "br" }],
    toDOM: () => ["br"],
  },

  raw_inline: {
    inline: true, group: "inline", atom: true,
    attrs: { format: { default: "html" }, text: { default: "" } },
    toDOM: n => ["code", { class: "raw-inline" }, n.attrs.text],
  },
};

const marks: Record<string, MarkSpec> = {
  // order = nesting order when serialising (outermost first)
  link: {
    attrs: { href: { default: "" }, title: { default: "" }, ...attrSpec },
    inclusive: false,
    parseDOM: [{ tag: "a[href]", getAttrs: d => ({ href: (d as HTMLElement).getAttribute("href"), title: (d as HTMLElement).getAttribute("title") || "" }) }],
    toDOM: m => ["a", { href: m.attrs.href, title: m.attrs.title || null, class: "pd-link" }, 0],
  },
  span: {
    attrs: { ...attrSpec },
    parseDOM: [{ tag: "span.pd-span" }],
    toDOM: m => ["span", domAttrs(m.attrs, "pd-span"), 0],
  },
  strong: {
    parseDOM: [{ tag: "strong" }, { tag: "b" }],
    toDOM: () => ["strong", 0],
  },
  em: {
    parseDOM: [{ tag: "em" }, { tag: "i" }],
    toDOM: () => ["em", 0],
  },
  underline: { parseDOM: [{ tag: "u" }], toDOM: () => ["u", 0] },
  smallcaps: { toDOM: () => ["span", { style: "font-variant: small-caps" }, 0] },
  strike: { parseDOM: [{ tag: "s" }, { tag: "del" }], toDOM: () => ["s", 0] },
  sup: { excludes: "sub", parseDOM: [{ tag: "sup" }], toDOM: () => ["sup", 0] },
  sub: { excludes: "sup", parseDOM: [{ tag: "sub" }], toDOM: () => ["sub", 0] },
  code: {
    attrs: { ...attrSpec },
    parseDOM: [{ tag: "code" }],
    toDOM: () => ["code", 0],
  },
};

export const schema = new Schema({ nodes, marks });
export const MARK_ORDER = Object.keys(marks);
