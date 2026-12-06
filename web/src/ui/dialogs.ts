// Small modal dialogs (no browser prompt(): WebView2 shows those with an ugly host title).
export interface Field { key: string; label: string; value: string; multiline?: boolean; placeholder?: string }

function modal(title: string, body: HTMLElement, buttons: { label: string; primary?: boolean; value: any }[], onKey?: (e: KeyboardEvent) => any): Promise<any> {
  return new Promise(resolve => {
    const back = document.createElement("div");
    back.className = "modal-back";
    const box = document.createElement("div");
    box.className = "modal";
    const h = document.createElement("h3");
    h.textContent = title;
    const bar = document.createElement("div");
    bar.className = "modal-buttons";
    const done = (v: any) => { back.remove(); resolve(v); };
    for (const b of buttons) {
      const btn = document.createElement("button");
      btn.textContent = b.label;
      if (b.primary) btn.className = "primary";
      btn.onclick = () => done(typeof b.value === "function" ? b.value() : b.value);
      bar.appendChild(btn);
    }
    box.append(h, body, bar);
    back.appendChild(box);
    back.addEventListener("keydown", e => {
      if (e.key === "Escape") { e.preventDefault(); done(null); }
      const r = onKey?.(e);
      if (r !== undefined) { e.preventDefault(); done(r); }
    });
    document.body.appendChild(back);
    (box.querySelector("input, textarea, select, button.primary") as HTMLElement | null)?.focus();
  });
}

export function editField(title: string, fields: Field[]): Promise<Record<string, string> | null> {
  const body = document.createElement("div");
  body.className = "form";
  const inputs: Record<string, HTMLInputElement | HTMLTextAreaElement> = {};
  for (const f of fields) {
    const label = document.createElement("label");
    label.textContent = f.label;
    const inp = f.multiline ? document.createElement("textarea") : document.createElement("input");
    inp.value = f.value;
    if (f.placeholder) inp.placeholder = f.placeholder;
    label.appendChild(inp);
    body.appendChild(label);
    inputs[f.key] = inp;
  }
  const read = () => Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.value]));
  return modal(title, body, [{ label: "Cancel", value: null }, { label: "OK", primary: true, value: read }],
    e => (e.key === "Enter" && !(e.target instanceof HTMLTextAreaElement)) || (e.key === "Enter" && e.ctrlKey) ? read() : undefined);
}

export function editSource(title: string, text: string): Promise<string | null> {
  const body = document.createElement("div");
  const ta = document.createElement("textarea");
  ta.className = "source-edit";
  ta.value = text;
  ta.spellcheck = false;
  body.appendChild(ta);
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = "Markdown/HTML source. Ctrl+Enter to apply.";
  body.appendChild(hint);
  return modal(title, body, [{ label: "Cancel", value: null }, { label: "Apply", primary: true, value: () => ta.value }],
    e => (e.key === "Enter" && e.ctrlKey ? ta.value : undefined));
}

export function confirmBox(title: string, message: string, buttons: { label: string; value: string; primary?: boolean }[]): Promise<string | null> {
  const p = document.createElement("p");
  p.className = "message";
  p.textContent = message;
  return modal(title, p, buttons);
}

export function custom(title: string, body: HTMLElement, buttons: { label: string; primary?: boolean; value: any }[]) {
  return modal(title, body, buttons);
}

let toastTimer: number | undefined;
export function toast(text: string, kind: "info" | "ok" | "error" = "info", action?: { label: string; run: () => void }) {
  let t = document.getElementById("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
  t.className = "show " + kind;
  t.textContent = text;
  if (action) {
    const b = document.createElement("button");
    b.textContent = action.label;
    b.onclick = () => { action.run(); t!.className = ""; };
    t.appendChild(b);
  }
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { t!.className = ""; }, kind === "error" ? 9000 : 4500);
}
