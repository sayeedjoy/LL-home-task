import { describe, expect, it } from "vitest";
import { normalize } from "./normalize.js";
import { checkEvidence } from "./evidence.js";
import { fixtureText } from "./testing/fixtures.js";

const lease = fixtureText("lease-excerpt-001");
const invoiceV2 = fixtureText("invoice-001.v2");

describe("normalize", () => {
  it("collapses newlines, tabs, NBSP and runs of spaces", () => {
    expect(normalize("a\n b\t\tc  d  ")).toBe("a b c d");
  });
  it("folds curly quotes and ligatures, drops soft hyphens", () => {
    expect(normalize("“Tenant” Landlord’s ﬁrst co­op")).toBe(
      `"Tenant" Landlord's first coop`,
    );
  });
  it("keeps case, digits, punctuation and hyphens", () => {
    expect(normalize("INV-2025-0847 $2,350.00")).toBe("INV-2025-0847 $2,350.00");
  });
});

describe("checkEvidence against real parser output", () => {
  it("matches the rent quote the parser splits across a line break", () => {
    const quote = "monthly rent of $2,350.00, due on\nthe first day";
    expect(checkEvidence(lease, quote)).toEqual({ ok: true, matches: 1, quote });
    expect(checkEvidence(lease, quote.replace("\n", " "))).toEqual({
      ok: false, reason: "EVIDENCE_NOT_IN_TEXT",
    });
  });
  it("rejects a quote the LLM rewrote with curly quotes", () => {
    expect(checkEvidence(lease, "Dana Okafor (“Tenant”)").ok).toBe(false);
  });
  it("does not fuzzy-match numbers", () => {
    expect(checkEvidence(lease, "monthly rent of $2350")).toEqual({
      ok: false,
      reason: "EVIDENCE_NOT_IN_TEXT",
    });
  });
  it("does not case-fold", () => {
    expect(checkEvidence(lease, "MONTHLY RENT OF $2,350.00").ok).toBe(false);
  });
  it("rejects a fabricated quote and empty evidence", () => {
    expect(checkEvidence(lease, "monthly rent of $2,450.00").ok).toBe(false);
    expect(checkEvidence(lease, "   ")).toEqual({ ok: false, reason: "EMPTY_EVIDENCE" });
    expect(checkEvidence(lease, null)).toEqual({ ok: false, reason: "EMPTY_EVIDENCE" });
  });
  it("counts ambiguous matches: the v2 issue date appears twice", () => {
    expect(checkEvidence(invoiceV2, "2025-09-14")).toMatchObject({ ok: true, matches: 2 });
    expect(checkEvidence(invoiceV2, "Issue Date: 2025-09-14")).toMatchObject({ ok: true, matches: 1 });
  });
});
