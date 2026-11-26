/**
 * Finds evidence quotes inside the raw parser text so they can be highlighted.
 *
 * Evidence is stored normalized (see packages/extraction/src/normalize.ts), while
 * the raw text keeps line breaks for display. We normalize the raw text one
 * character at a time, remembering which raw index produced each normalized
 * character, then map every match back to a raw [start, end) range.
 * The folding rules must stay in step with the server's `normalize`.
 */

const INVISIBLE = /\u00AD|\u200B|\u200C|\u200D|\uFEFF/
const WHITESPACE = /[\s\u00A0\u2007\u202F]/
const SINGLE_QUOTES = /[\u2018\u2019\u201A\u201B\u2032]/
const DOUBLE_QUOTES = /[\u201C\u201D\u201E\u201F\u2033]/
const LIGATURES: Record<string, string> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\uFB05": "st",
  "\uFB06": "st",
}

interface Folded {
  text: string
  /** rawIndex[i] is the raw index that produced folded character i. */
  rawIndex: number[]
}

function fold(raw: string): Folded {
  let text = ""
  const rawIndex: number[] = []
  let pendingSpace = -1

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (INVISIBLE.test(ch)) continue
    if (WHITESPACE.test(ch)) {
      if (pendingSpace < 0) pendingSpace = i
      continue
    }
    if (pendingSpace >= 0) {
      if (text.length > 0) {
        text += " "
        rawIndex.push(pendingSpace)
      }
      pendingSpace = -1
    }
    let out = ch
    if (SINGLE_QUOTES.test(ch)) out = "'"
    else if (DOUBLE_QUOTES.test(ch)) out = '"'
    else if (LIGATURES[ch]) out = LIGATURES[ch]!
    for (const c of out) {
      text += c
      rawIndex.push(i)
    }
  }
  return { text, rawIndex }
}

export function normalizeQuote(quote: string): string {
  return fold(quote).text
}

export interface Range {
  start: number
  end: number
}

/** Every raw-text range whose normalized form equals the normalized quote. */
export function findEvidence(raw: string, quote: string): Range[] {
  const needle = normalizeQuote(quote)
  if (!needle) return []
  const { text, rawIndex } = fold(raw)
  const ranges: Range[] = []
  let from = 0
  while (from <= text.length - needle.length) {
    const at = text.indexOf(needle, from)
    if (at < 0) break
    ranges.push({
      start: rawIndex[at]!,
      end: rawIndex[at + needle.length - 1]! + 1,
    })
    from = at + 1
  }
  return ranges
}

export interface Segment {
  text: string
  /** Index of the match within its ranges, or null for plain text. */
  match: number | null
}

/** Splits raw text into plain and highlighted segments (overlaps are merged). */
export function segment(raw: string, ranges: Range[]): Segment[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start)
  const merged: Range[] = []
  for (const r of sorted) {
    const last = merged[merged.length - 1]
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
    else merged.push({ ...r })
  }
  const out: Segment[] = []
  let cursor = 0
  merged.forEach((r, index) => {
    if (r.start > cursor) out.push({ text: raw.slice(cursor, r.start), match: null })
    out.push({ text: raw.slice(r.start, r.end), match: index })
    cursor = r.end
  })
  if (cursor < raw.length) out.push({ text: raw.slice(cursor), match: null })
  return out
}
