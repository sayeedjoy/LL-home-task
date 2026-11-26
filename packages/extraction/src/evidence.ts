import { normalize } from "./normalize.js";

export type EvidenceCheck =
  | { ok: true; matches: number }
  | { ok: false; reason: "EMPTY_EVIDENCE" | "EVIDENCE_NOT_IN_TEXT" };

/** Does the quoted evidence appear verbatim (after formatting normalization) in this version's text? */
export function checkEvidence(normalizedText: string, evidence: string | null | undefined): EvidenceCheck {
  const quote = normalize(evidence ?? "");
  if (quote.length === 0) return { ok: false, reason: "EMPTY_EVIDENCE" };
  const matches = countOccurrences(normalizedText, quote);
  return matches > 0 ? { ok: true, matches } : { ok: false, reason: "EVIDENCE_NOT_IN_TEXT" };
}

export function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) {
    count++;
  }
  return count;
}

/** Start offsets of every occurrence (used for highlighting). */
export function findOccurrences(haystack: string, needle: string): number[] {
  const out: number[] = [];
  if (needle.length === 0) return out;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) {
    out.push(i);
  }
  return out;
}
