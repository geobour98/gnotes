// Find in the open note. Shared by the find panel and the editor so both
// number the matches the same way.

/** One occurrence: 0-based line, and column range within that line. */
export type Match = { line: number; from: number; to: number };

export const MAX_MATCHES = 2000;

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Case-insensitive plain-text occurrences of `query`, in document order. */
export function findMatches(text: string, query: string): Match[] {
  if (!query) return [];
  const re = new RegExp(escapeRegExp(query), "gi");
  const out: Match[] = [];
  const lines = text.split("\n");
  for (let line = 0; line < lines.length; line++) {
    re.lastIndex = 0;
    for (let m = re.exec(lines[line]); m; m = re.exec(lines[line])) {
      out.push({ line, from: m.index, to: m.index + m[0].length });
      if (out.length >= MAX_MATCHES) return out;
    }
  }
  return out;
}
