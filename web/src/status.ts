// Review status per heading, kept in status.yaml at the course root (committed with the course):
//
//   statuses:                       # the pills: editable in the editor (Status settings)
//     - { id: todo, label: To check, color: "#8a90b0", role: unchecked }
//     ...
//   default: todo                   # status of a heading that has no entry
//   headings:
//     k3f9a2: done                  # heading uid: status id   (comment: the heading, for reading)
//
// Roles drive the automatic rules:
//   unchecked  setting it on a heading sets it on all its subheadings too
//   progress   a parent that is unchecked becomes "progress" when a subheading is started
//   done       counts as finished; when every subheading is done (or ignored), the parent is done too
//   ignore     not counted, its pill only shows when hovering the heading; cascades down like unchecked
import { parse } from "yaml";
import { host } from "./bridge";

export type Role = "unchecked" | "progress" | "done" | "ignore";
export interface Status { id: string; label: string; color: string; role: Role }
export interface StatusFile { statuses: Status[]; default: string; headings: Record<string, string> }

export const ROLES: Role[] = ["unchecked", "progress", "done", "ignore"];
export const ROLE_LABEL: Record<Role, string> = {
  unchecked: "to do (cascades down)", progress: "in progress", done: "done (rolls up)", ignore: "ignored (hidden, not counted)",
};

export const DEFAULT_STATUSES: Status[] = [
  { id: "todo", label: "To check", color: "#8a90b0", role: "unchecked" },
  { id: "progress", label: "In progress", color: "#f3ca81", role: "progress" },
  { id: "done", label: "Checked", color: "#4ca5b0", role: "done" },
  { id: "ignore", label: "Ignore", color: "#9aa0b8", role: "ignore" },
];

const FILE = "status.yaml";
export const store: StatusFile = { statuses: DEFAULT_STATUSES.map(s => ({ ...s })), default: "todo", headings: {} };
let listeners: (() => void)[] = [];
export const onStatusChange = (f: () => void) => listeners.push(f);
const changed = () => { for (const f of listeners) f(); };

export async function loadStatus() {
  let text = "";
  try { text = await host.readFile(FILE); } catch { return; }      // no file yet: defaults
  try {
    const y = parse(text) || {};
    if (Array.isArray(y.statuses) && y.statuses.length) {
      store.statuses = y.statuses
        .filter((s: any) => s && s.id)
        .map((s: any) => ({ id: String(s.id), label: String(s.label ?? s.id), color: String(s.color || "#8a90b0"), role: ROLES.includes(s.role) ? s.role : "progress" }));
    }
    store.default = store.statuses.some(s => s.id === y.default) ? String(y.default) : store.statuses[0].id;
    store.headings = {};
    for (const [k, v] of Object.entries(y.headings || {})) if (v) store.headings[String(k)] = String(v);
  } catch (e: any) {
    throw new Error(`status.yaml could not be read: ${e.message || e}`);
  }
}

// ------------------------------------------------------------------ writing
/** titles of the headings by uid, written as comments so the file stays readable */
let titleOf: (uid: string) => string = () => "";
export const setTitleLookup = (f: (uid: string) => string) => { titleOf = f; };

const q = (s: string) => (/^[\w .()-]+$/.test(s) && !/^\s|\s$/.test(s) && !/^(true|false|null|yes|no|on|off|~|[\d.]+)$/i.test(s) ? s : JSON.stringify(s));

export function serializeStatus(): string {
  const lines = [
    "# Review status per heading, kept by the Course Editor.",
    "# Headings are matched by their {uid=\"…\"} attribute in the Markdown; the comment after each entry is the heading.",
    "statuses:",
    ...store.statuses.map(s => `  - { id: ${q(s.id)}, label: ${q(s.label)}, color: "${s.color}", role: ${s.role} }`),
    `default: ${q(store.default)}`,
    "headings:",
  ];
  for (const [uid, st] of Object.entries(store.headings)) {
    const t = titleOf(uid).replace(/[\r\n]+/g, " ");
    lines.push(`  ${uid}: ${q(st)}` + (t ? `   # ${t}` : ""));
  }
  return lines.join("\n") + "\n";
}

let saveTimer = 0;
let lastWritten = "";
export function saveStatusSoon() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(saveStatusNow, 600);
}
export async function saveStatusNow() {
  clearTimeout(saveTimer);
  const text = serializeStatus();
  if (text === lastWritten) return;
  await host.writeFile(FILE, text);
  lastWritten = text;
}

// ------------------------------------------------------------------ lookups
export const statusById = (id: string): Status => store.statuses.find(s => s.id === id) || store.statuses.find(s => s.id === store.default) || store.statuses[0];
export const statusOf = (uid: string): Status => statusById(store.headings[uid] ?? store.default);
const firstOfRole = (r: Role) => store.statuses.find(s => s.role === r);

// ------------------------------------------------------------------ the rules
/** a heading in its file's tree: level and uid, in document order */
export interface Node { level: number; uid: string }

function setRaw(uid: string, id: string) {
  if (id === store.default) delete store.headings[uid];
  else store.headings[uid] = id;
}

/** subheadings (all levels) of heading i */
function descendants(hs: Node[], i: number): number[] {
  const out: number[] = [];
  for (let j = i + 1; j < hs.length && hs[j].level > hs[i].level; j++) out.push(j);
  return out;
}
const children = (hs: Node[], i: number) => descendants(hs, i).filter(j => parentOf(hs, j) === i);
function parentOf(hs: Node[], i: number): number {
  for (let j = i - 1; j >= 0; j--) if (hs[j].level < hs[i].level) return j;
  return -1;
}

/** set a heading's status and apply the cascade (down) and roll-up (up) rules within its file */
export function setStatus(hs: Node[], uid: string, id: string) {
  const i = hs.findIndex(h => h.uid === uid);
  const st = statusById(id);
  setRaw(uid, st.id);
  if (i >= 0) {
    // down
    if (st.role === "unchecked" || st.role === "ignore") {
      for (const j of descendants(hs, i)) if (hs[j].uid) setRaw(hs[j].uid, st.id);
    } else if (st.role === "done") {
      for (const j of descendants(hs, i)) if (hs[j].uid && statusOf(hs[j].uid).role !== "ignore") setRaw(hs[j].uid, st.id);
    }
    // up
    for (let p = parentOf(hs, i); p >= 0; p = parentOf(hs, p)) {
      if (!hs[p].uid) break;
      const pr = statusOf(hs[p].uid).role;
      if (pr === "ignore") break;
      const kids = children(hs, p).filter(j => hs[j].uid).map(j => statusOf(hs[j].uid).role).filter(r => r !== "ignore");
      const done = firstOfRole("done"), prog = firstOfRole("progress");
      if (kids.length && kids.every(r => r === "done")) { if (pr !== "done" && done) setRaw(hs[p].uid, done.id); }
      else if (pr === "done") { if (prog) setRaw(hs[p].uid, prog.id); else { const u = firstOfRole("unchecked"); if (u) setRaw(hs[p].uid, u.id); } }
      else if (pr === "unchecked" && kids.some(r => r === "done" || r === "progress") && prog) setRaw(hs[p].uid, prog.id);
    }
  }
  saveStatusSoon();
  changed();
}

/** counted headings (not ignored) and how many of them are done */
export function progress(uids: string[]): { done: number; total: number } {
  let done = 0, total = 0;
  for (const u of uids) {
    const r = statusOf(u).role;
    if (r === "ignore") continue;
    total++;
    if (r === "done") done++;
  }
  return { done, total };
}

/** after editing the status list: entries pointing at a removed status fall back to the default */
export function replaceStatuses(list: Status[], def: string) {
  store.statuses = list;
  store.default = list.some(s => s.id === def) ? def : list[0].id;
  for (const [u, s] of Object.entries(store.headings)) if (!list.some(x => x.id === s) || s === store.default) delete store.headings[u];
  saveStatusSoon();
  changed();
}

export function resetAll() { store.headings = {}; saveStatusSoon(); changed(); }

export function removeOrphans(live: Set<string>): number {
  let n = 0;
  for (const u of Object.keys(store.headings)) if (!live.has(u)) { delete store.headings[u]; n++; }
  if (n) { saveStatusSoon(); changed(); }
  return n;
}

/** text colour that reads on a pill of this colour */
export function inkOn(hex: string): string {
  const m = hex.replace("#", "").match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return "#fff";
  const [r, g, b] = m.slice(1).map(x => parseInt(x, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? "#1a1d33" : "#fff";
}
