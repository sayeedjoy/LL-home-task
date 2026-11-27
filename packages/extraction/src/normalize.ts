/**
 * Formatting normalization for value derivation and cross-version comparison. Evidence is
 * validated against the raw text before any normalization. This folds whitespace, typographic
 * quotes, invisible soft hyphens and explicit ligatures. Case, digits, currency symbols and hyphens stay intact:
 * "$2350" must not match "$2,350.00".
 */
const LIGATURES: Record<string, string> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\uFB05": "st",
  "\uFB06": "st",
};

export function normalize(input: string): string {
  return input
    .replace(/\u00AD|\u200B|\u200C|\u200D|\uFEFF/g, "")
    .replace(/[\uFB00-\uFB06]/g, (c) => LIGATURES[c] ?? c)
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\s\u00A0\u2007\u202F]+/g, " ")
    .trim();
}
