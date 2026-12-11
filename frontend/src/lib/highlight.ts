/**
 * Finds where a quote occurs in a passage, ignoring case, whitespace and
 * table pipes (the backend verified the quote with the same normalisation).
 * Returns [start, end) in the original passage, or null.
 */
export function findQuote(passage: string, quote: string): [number, number] | null {
  const skip = (ch: string) => /[\s|]/.test(ch);
  const norm: string[] = [];
  const map: number[] = [];
  for (let i = 0; i < passage.length; i++) {
    const ch = passage[i]!;
    if (skip(ch)) continue;
    norm.push(ch.toLowerCase());
    map.push(i);
  }
  // Use the first fragment of an elided quote ("a ... b").
  const target = (quote.split(/\.{3}|…/)[0] ?? quote)
    .replace(/^[\s"'“”‘’]+|[\s"'“”‘’.]+$/g, '')
    .split('')
    .filter((ch) => !skip(ch))
    .join('')
    .toLowerCase()
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'");
  if (!target) return null;
  const at = norm.join('').indexOf(target);
  if (at === -1) return null;
  return [map[at]!, map[at + target.length - 1]! + 1];
}
