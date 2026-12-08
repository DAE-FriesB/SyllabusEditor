// C# type names that pandoc's highlighter leaves plain (GameObject, NetworkObject, Vector3...).
// The same rule as cs_type_ranges() / cs_member_names() in the course's build.py (keep them in step), so the
// editor colours code exactly like the book.
//
// Without compiling we can't know what a name is, so this follows the C# naming conventions:
// a PascalCase name is a type when it is used like one:
//   declaration  GameObject go / List<int> xs / Foo[] a     static access  Vector3.zero / SendTo.Server
//   generic arg  GetComponent<NetworkObject>                after new/class/struct/typeof/is/as/:  new Vector3(...)
//   attribute    [SerializeField]                           cast  (GameObject)obj
// and not after a dot (a member: .Singleton), not before ( (a method: Instantiate(), which pandoc colours),
// not on using/namespace lines, not ALL_CAPS (constants), and not `Model.Id` when Model is declared or
// assigned as a field/property somewhere in the file's code.
// Corrections per course come from the course's syntaxhighlighting.yaml (csharp: types / dual / not_types),
// and keywords pandoc's highlighter misses (csharp: keywords: async, await...).

const TYPE_KW = new Set(["new", "class", "struct", "interface", "enum", "record", "typeof", "is", "as", "where", "default", "sizeof", "stackalloc"]);

/** the csharp: section of syntaxhighlighting.yaml */
export interface CsConfig {
  types: Set<string>;                 // always a type (Debug, Random...), even when a member has the name
  dual: Map<string, Set<string>>;     // type and property (NetworkManager): before a dot a type only with these members
  notTypes: Set<string>;              // never a type
  keywords: Set<string>;              // keywords pandoc leaves plain (async, await)
}
export const emptyCsConfig = (): CsConfig => ({ types: new Set(), dual: new Map(), notTypes: new Set(), keywords: new Set() });

/** parsed YAML (the whole file) -> its csharp: section */
export function csConfigFrom(y: any): CsConfig {
  const c = y?.csharp || {};
  const list = (v: unknown) => new Set(Array.isArray(v) ? v.map(String) : []);
  return {
    types: list(c.types),
    notTypes: list(c.not_types),
    keywords: list(c.keywords),
    dual: new Map(Object.entries(c.dual && typeof c.dual === "object" ? c.dual : {}).map(([k, v]) => [k, list(v)])),
  };
}
const NOT_NAME = new Set(["is", "as", "in", "and", "or", "when", "where", "switch", "with", "on", "by", "into", "select", "from"]);

export const isCSharp = (lang: string) => /^(csharp|cs|c#)$/i.test(lang);

/** s starts with '<': the text after the matching '>' (null if it does not close on this line) */
function skipGeneric(s: string): string | null {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "<") depth++;
    else if (c === ">") { if (--depth === 0) return s.slice(i + 1); }
    else if (";\n{}()=".includes(c)) return null;
  }
  return null;
}

/** the name ending at b is called: Foo(...) or Foo<T>(...). Pandoc marks every name after a dot as a
 *  function (fu), also properties (NetworkManager.Singleton, transform.position), which stay plain */
export function csIsCall(text: string, b: number): boolean {
  let after: string | null = text.slice(b).replace(/^[ \t]+/, "");
  if (after.startsWith("<")) after = (skipGeneric(after) ?? "").replace(/^[ \t]+/, "");
  return after.startsWith("(");
}

/** PascalCase names declared or assigned as a field or property in this code (all C# code of a file) */
export function csMemberNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const m of text.matchAll(/[\w>\]?]\s+([A-Z]\w*)\s*(?:\{|=>|=(?!=)|;)/g)) names.add(m[1]);
  for (const m of text.matchAll(/^\s*([A-Z]\w*)\s*(?:[-+*/]?=(?!=)|\+\+|--)/gm)) names.add(m[1]);
  return names;
}

const CS_NOISE = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|@?"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g;
/** text with comments and string/char literals blanked (same length), so they give no context */
const codeOnly = (text: string) => text.replace(CS_NOISE, s => s.replace(/[^\n]/g, " "));

/** [start, end] of the keywords pandoc doesn't know (cfg.keywords): as words, not after a dot, not in comments
 *  or strings; free(a, b) as in csTypeRanges (the same as cs_keyword_ranges in build.py) */
export function csKeywordRanges(text: string, free: (a: number, b: number) => boolean, cfg: CsConfig = emptyCsConfig()): [number, number][] {
  if (!cfg.keywords.size) return [];
  const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pat = new RegExp(`(?<![\\w.$@])(?:${[...cfg.keywords].sort((a, b) => b.length - a.length).map(esc).join("|")})\\b`, "g");
  const out: [number, number][] = [];
  for (const m of codeOnly(text).matchAll(pat)) { const a = m.index!, b = a + m[0].length; if (free(a, b)) out.push([a, b]); }
  return out;
}

/** [start, end] of the type names in C# code; free(a, b): the range is not coloured yet */
export function csTypeRanges(text: string, free: (a: number, b: number) => boolean, members: Set<string> = new Set(),
                             cfg: CsConfig = emptyCsConfig()): [number, number][] {
  const out: [number, number][] = [];
  text = codeOnly(text);
  for (const m of text.matchAll(/(?<![\w.$@])([A-Z][A-Za-z0-9_]*)\b/g)) {
    const name = m[1], a = m.index!, b = a + name.length;
    if (!free(a, b) || (name.length > 1 && name.toUpperCase() === name) || cfg.notTypes.has(name)) continue;
    const line = text.slice(text.lastIndexOf("\n", a - 1) + 1, a).trimStart();
    if (/^(using|namespace)\b/.test(line)) continue;
    const prev = text.slice(0, a).trimEnd();
    const pc = prev.slice(-1);
    if (pc === ".") continue;
    const kw = /[A-Za-z0-9_]$/.test(prev) ? (prev.match(/(\w+)$/)?.[1] ?? "") : "";
    const after = text.slice(b).replace(/^[ \t]+/, "");
    let after2 = after.startsWith("<") ? skipGeneric(after) : after;
    if (after2 !== null) after2 = after2.replace(/^[ \t]+/, "");
    const dual = cfg.dual.get(name);
    let ok: boolean;
    if (dual && after.startsWith(".")) ok = dual.has(after.match(/^\.\s*(\w+)/)?.[1] ?? "");   // NetworkManager.Singleton
    else if (cfg.types.has(name) || dual) ok = true;                                                // a known type
    else if (TYPE_KW.has(kw)) ok = true;
    else if (after2 !== null && after2.startsWith("(")) ok = false;                                   // a method
    else if (["[", "<", ":"].includes(pc) || after.startsWith(">") || (pc === "," && (after.startsWith(">") || after.startsWith(",")))) ok = true;
    else if (after.startsWith(".")) ok = !members.has(name);                                           // static access, unless a member
    else if (after2 !== null && /^(\[\s*\]|\?)*\s*[A-Za-z_]\w*/.test(after2)) {
      const nxt = after2.match(/^(?:\[\s*\]|\?)*\s*([A-Za-z_]\w*)/)![1];
      ok = !NOT_NAME.has(nxt);                                                                         // a declaration
    } else if (pc === "(" && after.startsWith(")") && /^\)\s*[\w(]/.test(after)) ok = true;            // cast
    else ok = false;
    if (ok) out.push([a, b]);
  }
  return out;
}
