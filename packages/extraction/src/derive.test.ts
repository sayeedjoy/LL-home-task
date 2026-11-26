import { describe, expect, it } from "vitest";
import { deriveValue, parseDate, parseNumericValue } from "./derive.js";

describe("deriveValue", () => {
  it("number from spelled-out and digit forms", () => {
    expect(deriveValue("number", 24, "twenty-four (24) months")).toEqual({ ok: true, normalized: "24" });
    expect(deriveValue("number", 24, "twenty-four months")).toEqual({ ok: true, normalized: "24" });
    expect(deriveValue("number", 12, "twenty-four (24) months").ok).toBe(false);
  });
  it("dates in ISO and long form", () => {
    expect(deriveValue("date", "2025-03-01", "commencing on March 1, 2025")).toEqual({
      ok: true,
      normalized: "2025-03-01",
    });
    expect(deriveValue("date", "March 1, 2025", "commencing on March 1, 2025")).toEqual({
      ok: true,
      normalized: "2025-03-01",
    });
    expect(deriveValue("date", "2025-09-14", "Issue Date: 2025-09-14")).toEqual({
      ok: true,
      normalized: "2025-09-14",
    });
  });
  it("rejects a value the quote does not support (lease end is not lease start)", () => {
    expect(deriveValue("date", "2025-03-01", "lease ending on February 28, 2027")).toEqual({
      ok: false,
      reason: "VALUE_EVIDENCE_MISMATCH",
    });
  });
  it("money canonicalizes to two decimals", () => {
    expect(deriveValue("money", "$2,350.00", "monthly rent of $2,350.00, due on")).toEqual({
      ok: true,
      normalized: "2350.00",
    });
    expect(deriveValue("money", 5230.29, "Total Due: $5,230.29")).toEqual({
      ok: true,
      normalized: "5230.29",
    });
    expect(deriveValue("money", 4815, "Total Due: $5,230.29").ok).toBe(false);
  });
  it("percent in percentage points", () => {
    expect(deriveValue("percent", 4.2, "vacancy rate declined to 4.2%")).toEqual({
      ok: true,
      normalized: "4.2",
    });
    expect(deriveValue("percent", "3.8%", "a year-over-year increase of 3.8%")).toEqual({
      ok: true,
      normalized: "3.8",
    });
    expect(deriveValue("percent", 0.042, "vacancy rate declined to 4.2%").ok).toBe(false);
  });
  it("strings: case-insensitive containment", () => {
    expect(deriveValue("string", "Meridian Office Supplies LLC", "MERIDIAN OFFICE SUPPLIES LLC")).toEqual({
      ok: true,
      normalized: "Meridian Office Supplies LLC",
    });
    expect(deriveValue("string", "Acme Corp", "MERIDIAN OFFICE SUPPLIES LLC").ok).toBe(false);
  });
  it("type-invalid values", () => {
    expect(deriveValue("money", "about two thousand", "$2,000")).toEqual({ ok: false, reason: "TYPE_INVALID" });
    expect(deriveValue("date", "next Tuesday", "next Tuesday")).toEqual({ ok: false, reason: "TYPE_INVALID" });
    expect(deriveValue("string", "  ", "x")).toEqual({ ok: false, reason: "TYPE_INVALID" });
    expect(deriveValue("number", null, "24")).toEqual({ ok: false, reason: "TYPE_INVALID" });
  });
  it("known limitation: a real quote attached to the wrong field still derives", () => {
    // median_household_income is absent from the report; this quote is real but about rent.
    expect(deriveValue("money", 2540, "Two-bedroom units averaged $2,540").ok).toBe(true);
  });
});

describe("parsers", () => {
  it("parseNumericValue", () => {
    expect(parseNumericValue("$6,126.45")).toBe(6126.45);
    expect(parseNumericValue("4.2%")).toBe(4.2);
    expect(parseNumericValue("12 months")).toBeNull();
  });
  it("parseDate validates calendar dates and rejects extra text", () => {
    expect(parseDate("2025-02-30")).toBeNull();
    expect(parseDate("Feb 28, 2027")).toBe("2027-02-28");
    expect(parseDate("1 March 2025")).toBe("2025-03-01");
    expect(parseDate("issued 2025-09-14")).toBeNull();
  });
});
