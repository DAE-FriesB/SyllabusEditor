// The theory picker for an exercise heading, and the overview of exercise parts without theory.
import { linksOf, setLinks, linkStore, removeOrphanLinks } from "../links";
import { buildIndex, suggest, type Section, type Index } from "../suggest";
import { custom, toast } from "./dialogs";

/** what the dialogs need from the editor (main.ts) */
export interface LinkEnv {
  /** theory sections (syllabus headings with a uid), in book order, with their label and chapter */
  theory(): { sec: Section; label: string; chapter: string }[];
  /** an exercise heading's section, with the text of its subheadings */
  exerciseSection(uid: string): Section | null;
  label(uid: string): string | null;
  goto(uid: string): void;
  /** per exercise file: its title and its gaps (uid + label) */
  gaps(): { title: string; total: number; covered: number; items: { uid: string; label: string }[] }[];
  liveUids(): Set<string>;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e;
};

let cached: { key: string; ix: Index } | null = null;
function indexOf(env: LinkEnv) {
  const th = env.theory();
  const key = th.map(t => t.sec.uid + t.sec.terms.size).join();
  if (!cached || cached.key !== key) cached = { key, ix: buildIndex(th.map(t => t.sec)) };
  return { th, ix: cached.ix };
}

export async function pickTheory(env: LinkEnv, exUid: string) {
  const { th, ix } = indexOf(env);
  const byUid = new Map(th.map(t => [t.sec.uid, t]));
  const ex = env.exerciseSection(exUid);
  const orig = linksOf(exUid);
  let linked = [...(orig || [])];
  let none = !!orig && !orig.length;
  let dismissed = [...(linkStore.dismissed[exUid] || [])];

  const body = el("div", "link-picker");
  const head = el("p", "hint");
  head.textContent = `Which syllabus headings does “${env.label(exUid) || "this part"}” practise? Linking a heading covers its subheadings too.`;
  const linkedBox = el("div", "lp-linked");
  const sugBox = el("div", "lp-sugs");
  const search = el("input", "lp-search") as HTMLInputElement;
  search.type = "search";
  search.placeholder = "Search the syllabus headings (title or number, e.g. 3.4 or NetworkVariable)";
  const results = el("div", "lp-results");
  const noneLbl = el("label", "lp-none");
  const noneCb = el("input") as HTMLInputElement;
  noneCb.type = "checkbox";
  noneLbl.append(noneCb, " No theory needed for this part (not a gap)");

  const toggle = (u: string) => {
    linked = linked.includes(u) ? linked.filter(x => x !== u) : [...linked, u];
    if (linked.length) none = false;
    draw();
  };
  const row = (u: string, extra?: HTMLElement[]) => {
    const t = byUid.get(u);
    const r = el("div", "lp-row" + (linked.includes(u) ? " on" : ""));
    const lab = el("span", "lp-lab", t ? t.label : env.label(u) || "(deleted heading)");
    const ch = el("span", "lp-ch", t ? t.chapter : "");
    r.append(el("span", "lp-check", linked.includes(u) ? "✓" : ""), lab, ch, ...(extra || []));
    r.onclick = () => toggle(u);
    return r;
  };

  const draw = () => {
    linkedBox.innerHTML = "";
    if (linked.length) {
      for (const u of linked) {
        const c = el("span", "lp-chip", byUid.get(u)?.label || env.label(u) || "(deleted heading)");
        const x = el("button", "", "✕");
        x.title = "Remove";
        x.onclick = () => toggle(u);
        c.append(x);
        linkedBox.append(c);
      }
    } else linkedBox.append(el("span", "lp-empty", none ? "No theory needed" : "Nothing linked yet"));
    noneCb.checked = none;
    noneLbl.style.display = linked.length ? "none" : "";

    sugBox.innerHTML = "";
    if (ex) {
      const sugs = suggest(ix, ex, new Set([...linked, ...dismissed]), 5);
      if (sugs.length) {
        sugBox.append(el("div", "lp-title", "Suggested"));
        for (const s of sugs) {
          const why = el("span", "lp-why", s.words.join(", "));
          const bar = el("span", "lp-score");
          bar.style.setProperty("--s", Math.min(100, Math.round(s.score * 160)) + "%");
          bar.title = `match ${(s.score * 100).toFixed(0)}%`;
          const no = el("button", "lp-no", "✕");
          no.title = "Not related: don't suggest it again for this part";
          no.onclick = e => { e.stopPropagation(); dismissed.push(s.uid); draw(); };
          sugBox.append(row(s.uid, [why, bar, no]));
        }
      }
    }
    drawResults();
  };
  const drawResults = () => {
    results.innerHTML = "";
    const q = search.value.trim().toLowerCase();
    if (!q) return;
    let n = 0;
    for (const t of th) {
      if (!t.label.toLowerCase().includes(q) && !t.chapter.toLowerCase().includes(q)) continue;
      results.append(row(t.sec.uid));
      if (++n >= 60) break;
    }
    if (!n) results.append(el("div", "lp-empty", "No syllabus heading matches"));
  };
  search.oninput = drawResults;
  noneCb.onchange = () => { none = noneCb.checked; draw(); };

  body.append(head, linkedBox, noneLbl, sugBox, search, results);
  draw();
  setTimeout(() => search.focus(), 50);
  const ok = await custom("Link theory", body, [{ label: "Cancel", value: false }, { label: "Save", primary: true, value: true }]);
  if (!ok) return;
  setLinks(exUid, linked.length ? linked : none ? [] : null, dismissed);
}

export async function linkOverview(env: LinkEnv) {
  const { th, ix } = indexOf(env);
  const byUid = new Map(th.map(t => [t.sec.uid, t]));
  const body = el("div", "link-overview");
  const draw = () => {
    body.innerHTML = "";
    const files = env.gaps();
    const total = files.reduce((a, f) => a + f.total, 0), covered = files.reduce((a, f) => a + f.covered, 0);
    const gaps = files.reduce((a, f) => a + f.items.length, 0);
    const sum = el("p", "hint");
    sum.textContent = `${covered} of ${total} exercise headings are covered: linked to theory (directly, through the heading above or through all their subheadings) or marked as needing none. ` +
      (gaps ? `${gaps} part${gaps > 1 ? "s" : ""} without theory:` : "No gaps: every exercise part is linked to theory.");
    body.append(sum);
    for (const f of files) {
      const g = el("div", "lo-file");
      const h = el("div", "lo-head");
      h.append(el("b", "", f.title), el("span", f.items.length ? "lo-count gap" : "lo-count", f.items.length ? `${f.items.length} without theory` : "complete"));
      g.append(h);
      for (const it of f.items) {
        const r = el("div", "lo-row");
        const lab = el("button", "lo-lab", it.label);
        lab.title = "Go to this part";
        lab.onclick = () => { close(); env.goto(it.uid); };
        r.append(lab);
        const ex = env.exerciseSection(it.uid);
        const sugs = ex ? suggest(ix, ex, new Set(linkStore.dismissed[it.uid] || []), 2) : [];
        for (const s of sugs) {
          const c = el("button", "lo-sug", "+ " + (byUid.get(s.uid)?.label || ""));
          c.title = `Link this suggestion (${s.words.join(", ")})`;
          c.onclick = () => { setLinks(it.uid, [...(linksOf(it.uid) || []), s.uid]); draw(); };
          r.append(c);
        }
        const none = el("button", "lo-none", "No theory needed");
        none.title = "This part needs no theory (e.g. objectives, submission): it is no longer a gap";
        none.onclick = () => { setLinks(it.uid, []); draw(); };
        r.append(none);
        const more = el("button", "lo-more", "Pick…");
        more.onclick = async () => { close(); await pickTheory(env, it.uid); };
        r.append(more);
        g.append(r);
      }
      body.append(g);
    }
    const orphans = (() => { const live = env.liveUids(); let n = 0; for (const [e, t] of Object.entries(linkStore.links)) { if (!live.has(e)) n++; n += t.filter(u => !live.has(u)).length; } return n; })();
    if (orphans) {
      const b = el("button", "lo-clean", `Remove ${orphans} link${orphans > 1 ? "s" : ""} to deleted headings`);
      b.onclick = () => { const n = removeOrphanLinks(env.liveUids()); toast(`Removed ${n} link(s)`, "ok"); draw(); };
      body.append(b);
    }
  };
  let close = () => {};
  draw();
  const p = custom("Exercises ↔ theory", body, [{ label: "Close", primary: true, value: true }]);
  // the overview's modal closes on Escape (resolves its promise)
  const back = [...document.querySelectorAll<HTMLElement>(".modal-back")].pop();
  close = () => back?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await p;
}
