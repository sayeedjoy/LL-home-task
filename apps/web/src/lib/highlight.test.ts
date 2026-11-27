import { describe, expect, it } from "vitest"

import { findEvidence, normalizeQuote, segment } from "./highlight"

describe("findEvidence", () => {
  it("matches a quote the parser split across a line break", () => {
    const raw = "Monthly rent shall be\n  $2,350.00 payable on the first."
    const [range] = findEvidence(raw, "rent shall be $2,350.00")
    expect(range).toBeDefined()
    expect(raw.slice(range!.start, range!.end)).toBe("rent shall be\n  $2,350.00")
  })

  it("finds legacy evidence saved with folded quotes and ligatures", () => {
    const raw = "The \u201C\uFB01nal\u201D notice"
    const [range] = findEvidence(raw, '"final" notice')
    expect(raw.slice(range!.start, range!.end)).toBe("\u201C\uFB01nal\u201D notice")
  })

  it("highlights only exact occurrences when the stored quote is verbatim", () => {
    const raw = 'The “Tenant” signed. The "Tenant" signed.'
    const ranges = findEvidence(raw, '"Tenant"')
    expect(ranges.map(({ start, end }) => raw.slice(start, end))).toEqual(['"Tenant"'])
  })

  it("does not fold digits or punctuation", () => {
    expect(findEvidence("Total $2,350.00", "$2350")).toEqual([])
  })

  it("returns every occurrence of an ambiguous quote", () => {
    const raw = "Issued 2025-09-14.\nDue 2025-09-14."
    expect(findEvidence(raw, "2025-09-14")).toHaveLength(2)
  })

  it("collapses NBSP and line breaks, and trims", () => {
    expect(normalizeQuote("  a \u00A0 b\n")).toBe("a b")
  })

  it("ignores soft hyphens the parser leaves in words", () => {
    const raw = "Secu\u00ADrity deposit"
    const [range] = findEvidence(raw, "Security deposit")
    expect(raw.slice(range!.start, range!.end)).toBe(raw)
  })
})

describe("segment", () => {
  it("splits text into plain and highlighted runs", () => {
    const raw = "one two three"
    expect(segment(raw, [{ start: 4, end: 7 }])).toEqual([
      { text: "one ", match: null },
      { text: "two", match: 0 },
      { text: " three", match: null },
    ])
  })
})
