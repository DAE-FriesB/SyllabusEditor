// Find the exact source text of tables in a Markdown file, so the editor can keep them verbatim
// (hand-formatted HTML tables and pipe tables are not rewritten on save).

export interface SourceRegions { html: string[]; pipe: string[] }

export function findSourceRegions(src: string): SourceRegions {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const html: string[] = [], pipe: string[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const f = l.match(/^(`{3,}|~{3,})/);
    if (fence) { if (f && f[1][0] === fence[0] && f[1].length >= fence.length && l.trim() === f[1]) fence = null; continue; }
    if (f) { fence = f[1]; continue; }

    // top-level HTML table (not indented: inside lists the editor re-serialises instead)
    if (/^<table\b/i.test(l)) {
      let depth = 0, j = i;
      for (; j < lines.length; j++) {
        depth += (lines[j].match(/<table\b/gi) || []).length;
        depth -= (lines[j].match(/<\/table\s*>/gi) || []).length;
        if (depth <= 0) break;
      }
      if (j < lines.length) {
        // the region ends at the line holding </table>; anything after it on that line would be lost
        if (/<\/table\s*>\s*$/i.test(lines[j])) html.push(lines.slice(i, j + 1).join("\n"));
        else html.push("\u0000");          // unusable, forces the fallback for this index
        i = j;
      }
      continue;
    }

    // pipe table: header row, separator row, body rows; preceded by a blank line
    if (/^\|/.test(l) && i + 1 < lines.length && /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/.test(lines[i + 1]) && (i === 0 || lines[i - 1].trim() === "")) {
      let j = i + 2;
      while (j < lines.length && /^\|/.test(lines[j])) j++;
      const hasCaption = j + 1 < lines.length && lines[j].trim() === "" && /^:\s/.test(lines[j + 1]);
      pipe.push(hasCaption ? "\u0000" : lines.slice(i, j).join("\n"));
      i = j - 1;
    }
  }
  return { html, pipe };
}
