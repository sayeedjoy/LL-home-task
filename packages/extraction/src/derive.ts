import type { FieldType } from "@app/shared";
import { normalize } from "./normalize.js";

export type Derivation =
  | { ok: true; normalized: string }
  | { ok: false; reason: "TYPE_INVALID" | "VALUE_EVIDENCE_MISMATCH" };

/**
 * Canonicalize the LLM's value for its field type, then require that the same canonical value can
 * be read out of the quoted evidence. "The quote exists" is not enough; the quote must support the
 * value (a lease-end quote cannot support a lease-start date).
 *
 * Canonical forms: money → "1234.50", percent/number → shortest decimal ("4.2", "24"),
 * date → "YYYY-MM-DD", string → the trimmed, normalized value.
 */
export function deriveValue(type: FieldType, value: unknown, evidence: string): Derivation {
  const quote = normalize(evidence);
  switch (type) {
    case "string": {
      if (typeof value !== "string" || normalize(value).length === 0) return invalid();
      const canonical = normalize(value);
      return quote.toLowerCase().includes(canonical.toLowerCase())
        ? { ok: true, normalized: canonical }
        : mismatch();
    }
    case "money":
    case "percent":
    case "number": {
      const n = parseNumericValue(value);
      if (n === null) return invalid();
      const candidates = numbersIn(quote, { words: type === "number" });
      if (!candidates.some((c) => Math.abs(c - n) < 1e-9)) return mismatch();
      return { ok: true, normalized: type === "money" ? n.toFixed(2) : String(n) };
    }
    case "date": {
      const iso = typeof value === "string" ? parseDate(value.trim()) : null;
      if (iso === null) return invalid();
      return datesIn(quote).includes(iso) ? { ok: true, normalized: iso } : mismatch();
    }
  }
}

const invalid = (): Derivation => ({ ok: false, reason: "TYPE_INVALID" });
const mismatch = (): Derivation => ({ ok: false, reason: "VALUE_EVIDENCE_MISMATCH" });

// ---------- numbers ----------

const NUMBER_TOKEN = /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?/g;

/** Accepts 2350, "2350.00", "$2,350.00", "4.2%", "24". Rejects anything with other text. */
export function parseNumericValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/^\$\s*/, "").replace(/\s*%$/, "");
  if (!/^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

const UNITS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const WORD_NUMBER = new RegExp(
  `\\b(?:(${TENS.slice(2).join("|")})(?:[- ](${UNITS.slice(1, 10).join("|")}))?|(${UNITS.join("|")}))\\b`,
  "gi",
);

function numbersIn(text: string, options: { words: boolean }): number[] {
  const out = [...text.matchAll(NUMBER_TOKEN)].map((m) => Number(m[0].replace(/,/g, "")));
  if (options.words) {
    for (const m of text.matchAll(WORD_NUMBER)) {
      if (m[3]) out.push(UNITS.indexOf(m[3].toLowerCase()));
      else if (m[1]) out.push(TENS.indexOf(m[1].toLowerCase()) * 10 + (m[2] ? UNITS.indexOf(m[2].toLowerCase()) : 0));
    }
  }
  return out;
}

// ---------- dates ----------

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];
const MONTH_PATTERN = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const MDY_DATE = new RegExp(`\\b${MONTH_PATTERN}\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, "gi");
const DMY_DATE = new RegExp(`\\b(\\d{1,2})\\s+${MONTH_PATTERN},?\\s+(\\d{4})\\b`, "gi");

function monthIndex(name: string): number {
  const key = name.toLowerCase().replace(/\.$/, "").slice(0, 3);
  return MONTHS.findIndex((m) => m.startsWith(key)) + 1;
}

function toIso(y: number, m: number, d: number): string | null {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function datesIn(text: string): string[] {
  const out: (string | null)[] = [];
  for (const m of text.matchAll(ISO_DATE)) out.push(toIso(+m[1]!, +m[2]!, +m[3]!));
  for (const m of text.matchAll(MDY_DATE)) out.push(toIso(+m[3]!, monthIndex(m[1]!), +m[2]!));
  for (const m of text.matchAll(DMY_DATE)) out.push(toIso(+m[3]!, monthIndex(m[2]!), +m[1]!));
  return out.filter((d): d is string => d !== null);
}

const anchored = (re: RegExp) => new RegExp(`^${re.source.replace(/^\\b|\\b$/g, "")}$`, "i");
const ISO_ONLY = anchored(ISO_DATE);
const MDY_ONLY = anchored(MDY_DATE);
const DMY_ONLY = anchored(DMY_DATE);

/** Parse a value that is exactly one date: ISO, "Month D, YYYY" or "D Month YYYY". */
export function parseDate(value: string): string | null {
  const v = normalize(value);
  let m: RegExpMatchArray | null;
  if ((m = v.match(ISO_ONLY))) return toIso(+m[1]!, +m[2]!, +m[3]!);
  if ((m = v.match(MDY_ONLY))) return toIso(+m[3]!, monthIndex(m[1]!), +m[2]!);
  if ((m = v.match(DMY_ONLY))) return toIso(+m[3]!, monthIndex(m[2]!), +m[1]!);
  return null;
}
