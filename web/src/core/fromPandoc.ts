// pandoc JSON AST  ->  ProseMirror document
import { Node as PMNode, Mark } from "prosemirror-model";
import { schema, type PAttr } from "./schema";
import { IdTracker } from "./ids";
import { serializeBlocks, pipeTable } from "./serialize";
import { canonicalInline } from "./inline";
import { findSourceRegions, type SourceRegions } from "./sourceRegions";

const isList = (n: PMNode) => n.type.name === "bullet_list" || n.type.name === "ordered_list";

export type PEl = { t: string; c?: any };
export interface PandocDoc { "pandoc-api-version": number[]; meta: any; blocks: PEl[] }

export class UnsupportedError extends Error {}

export const toAttr = (a: [string, string[], [string, string][]]): PAttr => ({ id: a[0], classes: a[1], kv: a[2] });

/** plain text of pandoc inlines, as pandoc's stringify (used for identifiers and alt text) */
export function stringify(inl: PEl[]): string {
  let s = "";
  for (const x of inl) {
    switch (x.t) {
      case "Str": s += x.c; break;
      case "Space": case "SoftBreak": case "LineBreak": s += " "; break;
      case "Code": s += x.c[1]; break;
      case "Math": s += x.c[1]; break;
      case "Quoted": s += (x.c[0].t === "DoubleQuote" ? "“" : "‘") + stringify(x.c[1]) + (x.c[0].t === "DoubleQuote" ? "”" : "’"); break;
      case "Emph": case "Strong": case "Strikeout": case "Superscript": case "Subscript": case "SmallCaps": case "Underline": s += stringify(x.c); break;
      case "Span": s += stringify(x.c[1]); break;
      case "Link": case "Image": s += stringify(x.c[1]); break;
      case "Cite": s += stringify(x.c[1]); break;
      default: break;   // RawInline, Note
    }
  }
  return s;
}

const isHtmlTableStart = (b: PEl) => b.t === "RawBlock" && b.c[0] === "html" && /^\s*<table\b/i.test(b.c[1]);

class Converter {
  ids = new IdTracker();
  inRegion = false;
  /** verbatim source text of top-level tables, in document order (when it could be matched) */
  src: SourceRegions | null = null;
  private htmlIdx = 0;
  private pipeIdx = 0;

  blocks(bs: PEl[], top = false): PMNode[] {
    const out: PMNode[] = [];
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (top && this.src && b.t === "Table") {
        const text = this.src.pipe[this.pipeIdx++];
        if (text && text !== "\u0000") { out.push(schema.nodes.region.create({ kind: "table", markdown: text })); continue; }
      }
      // an HTML table written as raw HTML with Markdown in its cells: keep the whole thing as one region
      if (!this.inRegion && isHtmlTableStart(b)) {
        const end = this.findTableEnd(bs, i);
        const verbatim = top && this.src ? this.src.html[this.htmlIdx++] : undefined;
        if (end >= 0 && verbatim && verbatim !== "\u0000") {
          out.push(schema.nodes.region.create({ kind: "html", markdown: verbatim }));
          i = end;
          continue;
        }
        if (end >= 0) {
          const slice = bs.slice(i, end + 1);
          const sub = new Converter();            // ids inside the region are not tracked separately
          sub.ids = this.ids;
          sub.inRegion = true;
          out.push(schema.nodes.region.create({ kind: "html", markdown: serializeBlocks(sub.blocks(slice)) }));
          i = end;
          continue;
        }
      }
      const ns = this.block(b);
      // two lists in a row: the file separates them somehow (pandoc's writer uses <!-- -->); keep a visible separator
      const prev = out[out.length - 1];
      if (prev && isList(prev) && ns.length && isList(ns[0])) out.push(schema.nodes.raw_block.create({ format: "html", text: "<!-- -->" }));
      out.push(...ns);
    }
    return out;
  }

  private findTableEnd(bs: PEl[], start: number): number {
    let depth = 0;
    for (let j = start; j < bs.length; j++) {
      const b = bs[j];
      if (b.t !== "RawBlock" || b.c[0] !== "html") continue;
      const t: string = b.c[1];
      depth += (t.match(/<table\b/gi) || []).length;
      depth -= (t.match(/<\/table\s*>/gi) || []).length;
      if (depth <= 0) return j;
    }
    return -1;
  }

  block(b: PEl): PMNode[] {
    const S = schema.nodes;
    switch (b.t) {
      case "Para":
      case "Plain":
      {
        // paragraphs that are empty once normalised (Word spacers like "** **") are not written back
        const content = canonicalInline(this.inlines(b.c));
        return content.length ? [S.paragraph.create(null, content)] : [];
      }
      case "Header": {
        const [level, attr, inl] = b.c;
        const a = toAttr(attr);
        const auto = this.ids.isAuto(a.id, stringify(inl));
        return [S.heading.create({ level, id: auto ? "" : a.id, classes: a.classes, kv: a.kv }, canonicalInline(this.inlines(inl)))];
      }
      case "CodeBlock": {
        const a = toAttr(b.c[0]);
        const text: string = b.c[1];
        return [S.code_block.create({ lang: a.classes[0] || "", id: a.id, classes: a.classes.slice(1), kv: a.kv }, text ? schema.text(text) : null)];
      }
      case "BlockQuote":
        return [S.blockquote.create(null, this.nonEmpty(this.blocks(b.c)))];
      case "HorizontalRule":
        return [S.horizontal_rule.create()];
      case "BulletList":
        return [S.bullet_list.create({ tight: this.isTight(b.c) }, b.c.map((item: PEl[]) => this.item(item)))];
      case "OrderedList": {
        const [[start, style, delim], items] = b.c;
        return [S.ordered_list.create({ tight: this.isTight(items), start, style: style.t, delim: delim.t }, items.map((item: PEl[]) => this.item(item)))];
      }
      case "Div": {
        const a = toAttr(b.c[0]);
        return [S.div.create({ ...a }, this.nonEmpty(this.blocks(b.c[1])))];
      }
      case "RawBlock":
        return [S.raw_block.create({ format: b.c[0], text: b.c[1] })];
      case "Table":
        return [S.region.create({ kind: "table", markdown: pipeTable(b.c, inl => serializeBlocks([S.paragraph.create(null, this.inlines(inl))])) })];
      case "LineBlock": {
        const lines: PEl[][] = b.c;
        const md = lines.map(l => "| " + serializeBlocks([S.paragraph.create(null, this.inlines(l))]).trim()).join("\n");
        return [S.region.create({ kind: "lineblock", markdown: md })];
      }
      case "Figure": {
        // not produced with -implicit_figures; keep its content
        return this.blocks(b.c[2]);
      }
      default:
        throw new UnsupportedError(`unsupported block: ${b.t}`);
    }
  }

  private isTight(items: PEl[][]): boolean {
    return items.every(it => it.length === 0 || it[0].t === "Plain");
  }

  private item(blocks: PEl[]): PMNode {
    return schema.nodes.list_item.create(null, this.nonEmpty(this.blocks(blocks)));
  }

  private nonEmpty(ns: PMNode[]): PMNode[] {
    return ns.length ? ns : [schema.nodes.paragraph.create()];
  }

  inlines(inl: PEl[], marks: readonly Mark[] = []): PMNode[] {
    const out: PMNode[] = [];
    const S = schema.nodes, M = schema.marks;
    const text = (s: string, ms: readonly Mark[] = marks) => { if (s) out.push(schema.text(s, ms)); };
    const withMark = (m: Mark, xs: PEl[]) => out.push(...this.inlines(xs, m.addToSet(marks)));
    for (const x of inl) {
      switch (x.t) {
        case "Str": text(x.c); break;
        case "Space": case "SoftBreak": text(" "); break;
        case "LineBreak": out.push(S.hard_break.create(null, null, marks)); break;
        case "Emph": withMark(M.em.create(), x.c); break;
        case "Strong": withMark(M.strong.create(), x.c); break;
        case "Strikeout": withMark(M.strike.create(), x.c); break;
        case "Superscript": withMark(M.sup.create(), x.c); break;
        case "Subscript": withMark(M.sub.create(), x.c); break;
        case "Underline": withMark(M.underline.create(), x.c); break;
        case "SmallCaps": withMark(M.smallcaps.create(), x.c); break;
        case "Span": withMark(M.span.create(toAttr(x.c[0])), x.c[1]); break;
        case "Code": text(x.c[1], M.code.create(toAttr(x.c[0])).addToSet(marks)); break;
        case "Quoted": {
          const dbl = x.c[0].t === "DoubleQuote";
          text(dbl ? "“" : "‘");
          out.push(...this.inlines(x.c[1], marks));
          text(dbl ? "”" : "’");
          break;
        }
        case "Link": {
          const [attr, content, [href, title]] = x.c;
          withMark(M.link.create({ href, title, ...toAttr(attr) }), content);
          break;
        }
        case "Image": {
          const [attr, alt, [src, title]] = x.c;
          out.push(S.image.create({ src, title, alt: stringify(alt), ...toAttr(attr) }, null, marks));
          break;
        }
        case "RawInline": out.push(S.raw_inline.create({ format: x.c[0], text: x.c[1] }, null, marks)); break;
        default:
          throw new UnsupportedError(`unsupported inline: ${x.t}`);
      }
    }
    return out;
  }
}

/** source: the Markdown the AST was read from; lets tables keep their exact original text */
export function pandocToDoc(p: PandocDoc, source?: string): PMNode {
  const c = new Converter();
  if (source !== undefined) {
    const regions = findSourceRegions(source);
    const nHtml = p.blocks.filter(isHtmlTableStart).length;
    const nPipe = p.blocks.filter(b => b.t === "Table").length;
    c.src = { html: regions.html.length === nHtml ? regions.html : [], pipe: regions.pipe.length === nPipe ? regions.pipe : [] };
  }
  const blocks = c.blocks(p.blocks, true);
  return schema.nodes.doc.create(null, blocks.length ? blocks : [schema.nodes.paragraph.create()]);
}

/** convert a snippet of pandoc blocks (e.g. a pasted or re-parsed region) */
export function pandocBlocksToNodes(blocks: PEl[]): PMNode[] {
  return new Converter().blocks(blocks);
}
