// pandoc's auto_identifiers algorithm (Text.Pandoc.Shared.inlineListToIdentifier + uniqueIdent),
// so the editor knows which heading ids pandoc generates by itself (those are not written to the file).

// Haskell's isSpace (Latin-1 only)
const isSpace = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\v" || c === " ";
const isAlphaNum = (c: string) => /[\p{L}\p{N}]/u.test(c);
const isAlpha = (c: string) => /\p{L}/u.test(c);

export function identFromText(text: string): string {
  const filtered = [...text.toLowerCase()].filter(c => isSpace(c) || isAlphaNum(c) || c === "_" || c === "-" || c === ".").join("");
  const words: string[] = [];
  let cur = "";
  for (const c of filtered) {
    if (isSpace(c)) { if (cur) { words.push(cur); cur = ""; } } else cur += c;
  }
  if (cur) words.push(cur);
  const joined = words.join("-");
  let i = 0;
  const chars = [...joined];
  while (i < chars.length && !isAlpha(chars[i])) i++;
  return chars.slice(i).join("");
}

export function uniqueIdent(base: string, used: Set<string>): string {
  const b = base || "section";
  if (!used.has(b)) return b;
  for (let n = 1; ; n++) {
    const cand = `${b}-${n}`;
    if (!used.has(cand)) return cand;
  }
}

/** Tracks ids in document order, like pandoc's reader state. */
export class IdTracker {
  used = new Set<string>();
  /** explicit id: register and return it; empty: generate from text */
  resolve(explicit: string, text: string): { id: string; auto: boolean } {
    if (explicit) { this.used.add(explicit); return { id: explicit, auto: false }; }
    const id = uniqueIdent(identFromText(text), this.used);
    this.used.add(id);
    return { id, auto: true };
  }
  /** would pandoc generate exactly this id for this text at this point? (registers it either way) */
  isAuto(id: string, text: string): boolean {
    const gen = uniqueIdent(identFromText(text), this.used);
    this.used.add(id);
    return gen === id;
  }
}
