// Links from the exercises to the theory, kept in links.yaml at the course root (committed with the course):
//
//   links:
//     a1b2c3: [k3f9a2, p0x7qe]     # exercise heading uid: the theory heading uids it practises
//     d4e5f6: []                   # an empty list: this heading needs no theory (not a gap)
//   dismissed:
//     a1b2c3: [x9y8z7]             # suggestions you rejected for this heading (not suggested again)
//
// A gap is an exercise heading that practises no theory: it has no links itself, its parent heading has none,
// and not all its subheadings are covered. Headings with the review status "Ignore" don't count.
import { parse } from "yaml";
import { host } from "./bridge";
import { statusOf } from "./status";

export interface LinkFile { links: Record<string, string[]>; dismissed: Record<string, string[]> }

const FILE = "links.yaml";
export const linkStore: LinkFile = { links: {}, dismissed: {} };
const listeners: (() => void)[] = [];
export const onLinksChange = (f: () => void) => listeners.push(f);
const changed = () => { for (const f of listeners) f(); };

const uidList = (v: any): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/[\s,]+/).filter(Boolean) : []);

export async function loadLinks() {
  let text = "";
  try { text = await host.readFile(FILE); } catch { return; }      // no file yet
  try {
    const y = parse(text) || {};
    linkStore.links = {};
    linkStore.dismissed = {};
    for (const [k, v] of Object.entries(y.links || {})) linkStore.links[String(k)] = uidList(v);
    for (const [k, v] of Object.entries(y.dismissed || {})) linkStore.dismissed[String(k)] = uidList(v);
  } catch (e: any) {
    throw new Error(`links.yaml could not be read: ${e.message || e}`);
  }
}

// ------------------------------------------------------------------ writing
/** "Ex 2.3 Spawning players" / "3.4 NetworkObject": labels by uid, written as comments */
let labelOf: (uid: string) => string = () => "";
export const setLinkLabels = (f: (uid: string) => string) => { labelOf = f; };

export function serializeLinks(): string {
  const lines = [
    "# Links from the exercises to the theory, kept by the Course Editor.",
    "# exercise heading uid: [theory heading uids]   (an empty list: needs no theory). Headings are matched by their {uid=\"…\"}.",
    "links:",
  ];
  for (const [ex, th] of Object.entries(linkStore.links)) {
    const c = [labelOf(ex), th.length ? "→ " + th.map(labelOf).filter(Boolean).join(", ") : "no theory needed"].filter(Boolean).join(" ").replace(/[\r\n]+/g, " ");
    lines.push(`  ${ex}: [${th.join(", ")}]` + (c ? `   # ${c}` : ""));
  }
  const dis = Object.entries(linkStore.dismissed).filter(([, v]) => v.length);
  if (dis.length) {
    lines.push("# rejected suggestions (not suggested again)", "dismissed:");
    for (const [ex, th] of dis) lines.push(`  ${ex}: [${th.join(", ")}]`);
  }
  return lines.join("\n") + "\n";
}

let saveTimer = 0;
let lastWritten = "";
export function saveLinksSoon() { clearTimeout(saveTimer); saveTimer = window.setTimeout(saveLinksNow, 600); }
export async function saveLinksNow() {
  clearTimeout(saveTimer);
  const text = serializeLinks();
  if (text === lastWritten) return;
  await host.writeFile(FILE, text);
  lastWritten = text;
}

// ------------------------------------------------------------------ editing
/** theory linked from an exercise heading; null = not decided (no entry) */
export const linksOf = (ex: string): string[] | null => linkStore.links[ex] ?? null;

export function setLinks(ex: string, theory: string[] | null, dismissed?: string[]) {
  if (theory === null) delete linkStore.links[ex];
  else linkStore.links[ex] = [...new Set(theory)];
  if (dismissed) {
    if (dismissed.length) linkStore.dismissed[ex] = [...new Set(dismissed)];
    else delete linkStore.dismissed[ex];
  }
  saveLinksSoon();
  changed();
}

/** exercise heading uids that link to a theory heading */
export function usedBy(theory: string): string[] {
  const out: string[] = [];
  for (const [ex, th] of Object.entries(linkStore.links)) if (th.includes(theory)) out.push(ex);
  return out;
}

export function removeOrphanLinks(live: Set<string>): number {
  let n = 0;
  for (const store of [linkStore.links, linkStore.dismissed]) {
    for (const [ex, th] of Object.entries(store)) {
      if (!live.has(ex)) { delete store[ex]; n++; continue; }
      const keep = th.filter(u => live.has(u));
      if (keep.length !== th.length) { store[ex] = keep; n += th.length - keep.length; }
    }
  }
  if (n) { saveLinksSoon(); changed(); }
  return n;
}

// ------------------------------------------------------------------ gaps
export interface HNode { level: number; uid: string }
export type Coverage = "linked" | "none-needed" | "inherited" | "children" | "gap" | "ignored";

/** coverage of every heading of an exercise file (same order as hs) */
export function coverage(hs: HNode[]): Coverage[] {
  const out: Coverage[] = new Array(hs.length);
  const parent = hs.map((h, i) => { for (let j = i - 1; j >= 0; j--) if (hs[j].level < h.level) return j; return -1; });
  // top-down: own links, or a parent that has links
  for (let i = 0; i < hs.length; i++) {
    const u = hs[i].uid;
    if (u && statusOf(u).role === "ignore") { out[i] = "ignored"; continue; }
    const l = u ? linksOf(u) : null;
    if (l && l.length) out[i] = "linked";
    else if (l) out[i] = "none-needed";
    else if (parent[i] >= 0 && ["linked", "inherited", "none-needed"].includes(out[parent[i]])) out[i] = "inherited";
  }
  // bottom-up: a heading whose subheadings are all covered is covered
  for (let i = hs.length - 1; i >= 0; i--) {
    if (out[i]) continue;
    const kids = hs.map((_, j) => j).filter(j => parent[j] === i);
    out[i] = kids.length && kids.every(j => out[j] !== "gap") ? "children" : "gap";
  }
  return out;
}

/** gaps worth showing: a gap without gaps below it (a parent of gaps is a gap because of them) */
export function gapIndexes(hs: HNode[], cov = coverage(hs)): number[] {
  const out: number[] = [];
  for (let i = 0; i < hs.length; i++) {
    if (cov[i] !== "gap") continue;
    let below = false;
    for (let j = i + 1; j < hs.length && hs[j].level > hs[i].level; j++) if (cov[j] === "gap") { below = true; break; }
    if (!below) out.push(i);
  }
  return out;
}
