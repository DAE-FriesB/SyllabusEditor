// Editing commands, keymap and input rules.
import { type Command, EditorState, Plugin, TextSelection, NodeSelection } from "prosemirror-state";
import { type MarkType, type NodeType, Fragment, Slice } from "prosemirror-model";
import { keymap } from "prosemirror-keymap";
import { history, undo, redo } from "prosemirror-history";
import { baseKeymap, toggleMark, setBlockType, wrapIn, lift, chainCommands, exitCode, joinUp, joinDown, selectParentNode } from "prosemirror-commands";
import { wrapInList, splitListItem, liftListItem, sinkListItem } from "prosemirror-schema-list";
import { inputRules, wrappingInputRule, textblockTypeInputRule, InputRule, smartQuotes, ellipsis, emDash } from "prosemirror-inputrules";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { schema } from "../core/schema";
import { editField } from "../ui/dialogs";

const S = schema.nodes, M = schema.marks;

// ------------------------------------------------------------------ queries
export function markActive(state: EditorState, type: MarkType): boolean {
  const { from, $from, to, empty } = state.selection;
  if (empty) return !!type.isInSet(state.storedMarks || $from.marks());
  return state.doc.rangeHasMark(from, to, type);
}

/** innermost ancestor of the selection of a given type */
export function findAncestor(state: EditorState, pred: (n: any) => boolean): { node: any; pos: number; depth: number } | null {
  const $f = state.selection.$from;
  for (let d = $f.depth; d > 0; d--) {
    const n = $f.node(d);
    if (pred(n)) return { node: n, pos: $f.before(d), depth: d };
  }
  if (state.selection instanceof NodeSelection && pred(state.selection.node)) return { node: state.selection.node, pos: state.selection.from, depth: $f.depth + 1 };
  return null;
}

export function blockTypeName(state: EditorState): string {
  const p = state.selection.$from.parent;
  if (p.type === S.heading) return "h" + p.attrs.level;
  if (p.type === S.code_block) return "code";
  return "p";
}

// ------------------------------------------------------------------ commands
export const setParagraph = setBlockType(S.paragraph);
/** a heading changing level keeps its attributes (id, classes, uid: its review status stays attached) */
export const setHeading = (level: number): Command => (state, dispatch) => {
  const { from, to } = state.selection;
  const tr = state.tr;
  let other = false;
  state.doc.nodesBetween(from, to, (n, pos) => {
    if (!n.isTextblock) return true;
    if (n.type === S.heading) { if (n.attrs.level !== level) tr.setNodeMarkup(pos, undefined, { ...n.attrs, level }); }
    else other = true;
    return false;
  });
  if (other) return setBlockType(S.heading, { level })(state, dispatch);
  if (dispatch && tr.docChanged) dispatch(tr.scrollIntoView());
  return true;
};
export const setCode = setBlockType(S.code_block, { lang: "csharp" });

export const toggleBullet: Command = (state, dispatch) => toggleList(S.bullet_list)(state, dispatch);
export const toggleOrdered: Command = (state, dispatch) => toggleList(S.ordered_list)(state, dispatch);

function toggleList(type: NodeType): Command {
  return (state, dispatch) => {
    const list = findAncestor(state, n => n.type === S.bullet_list || n.type === S.ordered_list);
    if (list && list.node.type === type) return liftListItem(S.list_item)(state, dispatch);
    if (list && dispatch) {
      dispatch(state.tr.setNodeMarkup(list.pos, type, type === S.ordered_list ? { tight: list.node.attrs.tight, start: 1 } : { tight: list.node.attrs.tight }));
      return true;
    }
    return wrapInList(type, { tight: true })(state, dispatch);
  };
}

/** wrap in / unwrap from / convert to a fenced div with this class (note, callout, caption) */
export function toggleDiv(cls: string): Command {
  return (state, dispatch) => {
    const div = findAncestor(state, n => n.type === S.div && !(n.attrs.classes as string[]).includes("diagram"));
    if (div) {
      const classes = div.node.attrs.classes as string[];
      if (classes.includes(cls)) {
        // unwrap: lift the div's content out
        if (dispatch) {
          const tr = state.tr;
          const range = tr.doc.resolve(div.pos + 1).blockRange(tr.doc.resolve(div.pos + div.node.nodeSize - 1));
          if (range) tr.lift(range, range.depth - 1);
          dispatch(tr);
        }
        return true;
      }
      if (dispatch) dispatch(state.tr.setNodeMarkup(div.pos, undefined, { ...div.node.attrs, classes: [cls] }));
      return true;
    }
    return wrapIn(S.div, { id: "", classes: [cls], kv: [] })(state, dispatch);
  };
}

export const insertNode = (node: any): Command => (state, dispatch) => {
  if (dispatch) {
    const tr = state.tr.replaceSelectionWith(node);
    dispatch(tr.scrollIntoView());
  }
  return true;
};

export function insertBlock(make: () => any): Command {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const node = make();
    const { $to } = state.selection;
    // insert after the current top-level-ish block
    let depth = $to.depth;
    while (depth > 0 && !$to.node(depth).isBlock) depth--;
    const pos = depth > 0 ? $to.after(depth) : $to.pos;
    const tr = state.tr.insert(pos, node);
    const sel = node.isAtom ? NodeSelection.create(tr.doc, pos) : TextSelection.near(tr.doc.resolve(pos + 1));
    dispatch(tr.setSelection(sel).scrollIntoView());
    return true;
  };
}

export const insertHr = insertBlock(() => S.horizontal_rule.create());

export const insertTable = insertBlock(() => S.region.create({
  kind: "table",
  markdown: "| Column 1 | Column 2 |\n|---|---|\n| cell | cell |",
}));

export function insertDiagram(name: string, height: string): Command {
  return insertBlock(() => S.div.create({ classes: ["diagram"], kv: [["name", name], ["height", height || "480"]] },
    S.paragraph.create(null, schema.text("Figure: "))));
}

export const clearFormatting: Command = (state, dispatch) => {
  const { from, to, empty } = state.selection;
  if (empty) return false;
  if (dispatch) {
    const tr = state.tr;
    for (const m of Object.values(schema.marks)) tr.removeMark(from, to, m);
    dispatch(tr);
  }
  return true;
};

/** Ctrl+K: add, edit or remove a link */
export const editLink: Command = (state, dispatch, view) => {
  if (!view) return false;
  const { from, to, empty, $from } = state.selection;
  const existing = M.link.isInSet($from.marks()) || (empty ? null : findMarkInRange(state, from, to, M.link));
  let range = { from, to };
  if (existing && empty) range = markExtent(state, from, existing);
  if (!existing && empty) return false;
  editField(existing ? "Edit link" : "Add link", [
    { key: "href", label: "URL (or #section-id)", value: existing ? existing.attrs.href : "https://" },
  ]).then(r => {
    if (!r) return;
    const tr = view.state.tr.removeMark(range.from, range.to, M.link);
    if (r.href.trim()) tr.addMark(range.from, range.to, M.link.create({ href: r.href.trim() }));
    view.dispatch(tr);
    view.focus();
  });
  return true;
};

function findMarkInRange(state: EditorState, from: number, to: number, type: MarkType) {
  let found: any = null;
  state.doc.nodesBetween(from, to, n => { if (!found) found = type.isInSet(n.marks); });
  return found;
}

function markExtent(state: EditorState, pos: number, mark: any) {
  const $p = state.doc.resolve(pos);
  const parent = $p.parent, start = $p.start();
  let from = pos, to = pos;
  let offset = 0;
  const ranges: { from: number; to: number; has: boolean }[] = [];
  parent.forEach(n => { ranges.push({ from: start + offset, to: start + offset + n.nodeSize, has: mark.isInSet(n.marks) }); offset += n.nodeSize; });
  const i = ranges.findIndex(r => r.from <= pos && pos <= r.to && r.has);
  if (i < 0) return { from, to };
  let a = i, b = i;
  while (a > 0 && ranges[a - 1].has) a--;
  while (b < ranges.length - 1 && ranges[b + 1].has) b++;
  return { from: ranges[a].from, to: ranges[b].to };
}

// ------------------------------------------------------------------ plugins
function buildInputRules() {
  return inputRules({
    rules: [
      ...smartQuotes, ellipsis, emDash,
      textblockTypeInputRule(/^(#{1,4})\s$/, S.heading, m => ({ level: m[1].length })),
      textblockTypeInputRule(/^```([a-z#+]*)\s$/, S.code_block, m => ({ lang: m[1] })),
      wrappingInputRule(/^\s*[-*]\s$/, S.bullet_list, { tight: true }),
      wrappingInputRule(/^(\d+)\.\s$/, S.ordered_list, m => ({ start: +m[1], tight: true }), (m, n) => n.childCount + n.attrs.start === +m[1]),
      wrappingInputRule(/^\s*>\s$/, S.blockquote),
      new InputRule(/`([^`]+)`$/, (state, m, start, end) =>
        state.tr.replaceWith(start, end, schema.text(m[1], [M.code.create()])).removeStoredMark(M.code)),
    ],
  });
}

export function buildKeymap(save: () => void) {
  const mod: Record<string, Command> = {
    "Mod-z": undo, "Mod-y": redo, "Shift-Mod-z": redo,
    "Mod-b": toggleMark(M.strong), "Mod-i": toggleMark(M.em), "Mod-`": toggleMark(M.code), "Mod-e": toggleMark(M.code),
    "Mod-k": editLink,
    "Mod-s": () => { save(); return true; },
    "Mod-Alt-0": setParagraph, "Mod-Alt-1": setHeading(1), "Mod-Alt-2": setHeading(2), "Mod-Alt-3": setHeading(3), "Mod-Alt-4": setHeading(4),
    "Shift-Enter": chainCommands(exitCode, (state, dispatch) => {
      if (dispatch) dispatch(state.tr.replaceSelectionWith(S.hard_break.create()).scrollIntoView());
      return true;
    }),
    "Enter": splitListItem(S.list_item),
    "Tab": sinkListItem(S.list_item),
    "Shift-Tab": liftListItem(S.list_item),
    "Alt-ArrowUp": joinUp, "Alt-ArrowDown": joinDown, "Mod-BracketLeft": lift, "Escape": selectParentNode,
  };
  return [keymap(mod), keymap(baseKeymap)];
}

/** code blocks: Tab inserts spaces, Enter stays inside */
const codeKeys = keymap({
  Tab: (state, dispatch) => {
    if (state.selection.$from.parent.type !== S.code_block) return false;
    if (dispatch) dispatch(state.tr.insertText("    "));
    return true;
  },
});

/** pasting plain text into a code block keeps it verbatim */
const pastePlainInCode = new Plugin({
  props: {
    handlePaste(view, e) {
      if (view.state.selection.$from.parent.type !== S.code_block) return false;
      const text = e.clipboardData?.getData("text/plain");
      if (text === undefined) return false;
      view.dispatch(view.state.tr.replaceSelection(new Slice(Fragment.from(schema.text(text.replace(/\r\n?/g, "\n"))), 0, 0)));
      return true;
    },
  },
});

export function plugins(save: () => void, extra: Plugin[] = []) {
  return [codeKeys, pastePlainInCode, buildInputRules(), ...buildKeymap(save), history(), dropCursor(), gapCursor(), ...extra];
}

export { undo, redo, toggleMark, lift, sinkListItem, liftListItem };
