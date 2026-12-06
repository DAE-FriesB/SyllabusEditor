// The review-status menu (click a pill or a dot) and the Status settings dialog.
import { store, statusOf, inkOn, replaceStatuses, resetAll, removeOrphans, ROLES, ROLE_LABEL, DEFAULT_STATUSES, type Status, type Role } from "../status";
import { custom, confirmBox, toast } from "./dialogs";

let openMenu: HTMLElement | null = null;
const closeMenu = () => { openMenu?.remove(); openMenu = null; };
document.addEventListener("mousedown", e => { if (openMenu && !openMenu.contains(e.target as Node)) closeMenu(); }, true);
document.addEventListener("keydown", e => { if (e.key === "Escape") closeMenu(); });
window.addEventListener("blur", closeMenu);

export function openStatusMenu(anchor: HTMLElement, uid: string, pick: (id: string) => void, settings: () => void) {
  closeMenu();
  const cur = statusOf(uid);
  const m = document.createElement("div");
  m.className = "status-menu";
  for (const s of store.statuses) {
    const b = document.createElement("button");
    b.className = s.id === cur.id ? "on" : "";
    const dot = document.createElement("i");
    dot.style.background = s.color;
    const hint = s.role === "unchecked" || s.role === "ignore" ? "also subheadings" : s.role === "done" ? "with subheadings" : "";
    b.append(dot, s.label);
    if (hint) { const h = document.createElement("small"); h.textContent = hint; b.append(h); }
    b.onclick = () => { closeMenu(); pick(s.id); };
    m.append(b);
  }
  m.append(document.createElement("hr"));
  const st = document.createElement("button");
  st.textContent = "Edit statuses…";
  st.onclick = () => { closeMenu(); settings(); };
  m.append(st);
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + "px";
  m.style.top = (r.bottom + 4 + h > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + "px";
  openMenu = m;
}

const slug = (s: string) => s.toLowerCase().normalize("NFD").replace(/[^\w]+/g, "-").replace(/^-|-$/g, "") || "status";

export async function statusSettings(liveUids: Set<string>) {
  const list: Status[] = store.statuses.map(s => ({ ...s }));
  let def = store.default;
  const body = document.createElement("div");
  body.className = "status-settings";

  const intro = document.createElement("p");
  intro.className = "hint";
  intro.textContent = "The statuses you can give a heading. The role sets the automatic rules: “to do” and “ignored” are copied to all subheadings; " +
    "when every subheading is “done”, the heading is done too. Ignored headings are not counted and their pill only shows on hover.";
  const rows = document.createElement("div");
  rows.className = "st-rows";
  const defSel = document.createElement("select");

  const draw = () => {
    rows.innerHTML = "";
    list.forEach((s, i) => {
      const r = document.createElement("div");
      r.className = "st-row";
      const color = document.createElement("input");
      color.type = "color"; color.value = s.color;
      const preview = document.createElement("span");
      preview.className = "status-pill";
      const paint = () => { preview.textContent = s.label || "…"; preview.style.background = s.color; preview.style.color = inkOn(s.color); };
      color.oninput = () => { s.color = color.value; paint(); };
      const label = document.createElement("input");
      label.value = s.label; label.placeholder = "Label";
      label.oninput = () => { s.label = label.value; paint(); drawDefault(); };
      const role = document.createElement("select");
      for (const ro of ROLES) role.add(new Option(ROLE_LABEL[ro], ro, false, ro === s.role));
      role.onchange = () => { s.role = role.value as Role; };
      const up = mini("↑", "Move up", () => { if (i > 0) { [list[i - 1], list[i]] = [list[i], list[i - 1]]; draw(); } });
      const del = mini("✕", "Remove this status (headings with it go back to the default)", () => {
        if (list.length <= 1) return;
        list.splice(i, 1);
        if (!list.some(x => x.id === def)) def = list[0].id;
        draw();
      });
      paint();
      r.append(color, label, role, preview, up, del);
      rows.append(r);
    });
    drawDefault();
  };
  const drawDefault = () => {
    defSel.innerHTML = "";
    for (const s of list) defSel.add(new Option(s.label || s.id, s.id, false, s.id === def));
  };
  defSel.onchange = () => { def = defSel.value; };

  const add = document.createElement("button");
  add.textContent = "+ Add status";
  add.onclick = () => { list.push({ id: "", label: "New status", color: "#b48ead", role: "progress" }); draw(); };
  const restore = document.createElement("button");
  restore.textContent = "Default list";
  restore.title = "Put back the four default statuses";
  restore.onclick = () => { list.splice(0, list.length, ...DEFAULT_STATUSES.map(s => ({ ...s }))); def = "todo"; draw(); };

  const defRow = document.createElement("label");
  defRow.className = "st-default";
  defRow.append("Default status", defSel);
  defRow.title = "The status of a heading that has none set";

  // semester tools: act right away (after a confirmation)
  const tools = document.createElement("div");
  tools.className = "st-tools";
  const orphans = Object.keys(store.headings).filter(u => !liveUids.has(u)).length;
  const reset = document.createElement("button");
  reset.textContent = "New semester: reset all headings…";
  reset.onclick = async () => {
    const n = Object.keys(store.headings).length;
    const c = await confirmBox("Reset all statuses", `Every heading goes back to “${statusOf("").label}” (${n} entries are cleared from status.yaml).\nGit keeps the old file, so you can still look it up.`,
      [{ label: "Cancel", value: "" }, { label: "Reset all", value: "y", primary: true }]);
    if (c) { resetAll(); toast("All headings reset", "ok"); }
  };
  const clean = document.createElement("button");
  clean.textContent = orphans ? `Remove ${orphans} entr${orphans > 1 ? "ies" : "y"} of deleted headings` : "No entries of deleted headings";
  clean.disabled = !orphans;
  clean.onclick = () => { const n = removeOrphans(liveUids); clean.textContent = `Removed ${n}`; clean.disabled = true; };
  tools.append(reset, clean);

  const actions = document.createElement("div");
  actions.className = "st-actions";
  actions.append(add, restore);
  body.append(intro, rows, actions, defRow, tools);
  draw();

  const ok = await custom("Review statuses", body, [{ label: "Cancel", value: false }, { label: "Save", primary: true, value: true }]);
  if (!ok) return;
  const used = new Set<string>();
  for (const s of list) {
    if (!s.label.trim()) s.label = "Status";
    if (!s.id) { let id = slug(s.label), k = 2; while (list.some(x => x !== s && x.id === id) || used.has(id)) id = slug(s.label) + "-" + k++; s.id = id; }
    used.add(s.id);
  }
  replaceStatuses(list, def);
}

function mini(text: string, title: string, run: () => void) {
  const b = document.createElement("button");
  b.className = "mini";
  b.textContent = text;
  b.title = title;
  b.onclick = run;
  return b;
}
