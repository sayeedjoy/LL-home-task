import { describe, expect, it } from "vitest";
import { FIELD_DEFINITIONS } from "@app/shared";
import { decideCarryOver, type PreviousValue } from "./carry-over.js";
import { FixtureProvider } from "./fixture-provider.js";
import { normalize } from "./normalize.js";
import { buildPrompt } from "./prompt.js";
import { parseLlmOutput, toRecords, type ExtractedRecord, type LlmOutput } from "./records.js";
import { fixtureText } from "./testing/fixtures.js";

const fields = FIELD_DEFINITIONS.invoice;
const v1Text = fixtureText("invoice-001");
const v2Text = fixtureText("invoice-001.v2");
const v2Normalized = normalize(v2Text);

async function extract(text: string, respond?: () => LlmOutput): Promise<ExtractedRecord[]> {
  const provider = new FixtureProvider(respond ? { respond } : {});
  const { output } = await provider.complete({ model: "fixture", ...buildPrompt("invoice", fields, text) });
  const parsed = parseLlmOutput(output);
  if (!parsed.ok) throw new Error(parsed.error);
  return toRecords(fields, parsed.output, text);
}

const reviewed = (r: ExtractedRecord): PreviousValue => ({
  valueNormalized: r.valueNormalized,
  evidence: r.evidence,
  gapReason: r.gapReason,
  currentReviewId: `review-${r.fieldKey}`,
});

function pendingFields(v1: ExtractedRecord[], v2: ExtractedRecord[]): string[] {
  return v2
    .filter((next) => {
      const prev = v1.find((p) => p.fieldKey === next.fieldKey)!;
      return decideCarryOver(reviewed(prev), next, v2Normalized).action === "pending";
    })
    .map((r) => r.fieldKey);
}

describe("decideCarryOver on the revised invoice", () => {
  it("leaves exactly due_date and total_amount pending", async () => {
    const [v1, v2] = await Promise.all([extract(v1Text), extract(v2Text)]);
    expect(pendingFields(v1, v2)).toEqual(["due_date", "total_amount"]);
  });

  it("carries the same passage when one quote includes more context than the other", async () => {
    const v1 = await extract(v1Text);
    // v2 quoted with maximal context everywhere, different from v1's quotes.
    const v2 = await extract(v2Text, () => ({
      fields: [
        { field: "invoice_number", value: "INV-2025-0847", evidence: "INVOICE (REVISED)\nInvoice Number: INV-2025-0847\nIssue Date", reason: null },
        { field: "issue_date", value: "2025-09-14", evidence: "2025-09-14", reason: null },
        { field: "due_date", value: "2025-11-13", evidence: "2025-11-13", reason: null },
        { field: "vendor_name", value: "Meridian Office Supplies LLC", evidence: "MERIDIAN OFFICE SUPPLIES", reason: null },
        { field: "total_amount", value: "6126.45", evidence: "$6,126.45", reason: null },
      ],
    }));
    // vendor_name: v2 quote lacks "LLC" so the model's value cannot derive from it -> gap -> pending.
    expect(v2.find((r) => r.fieldKey === "vendor_name")!.gapReason).toBe("VALUE_EVIDENCE_MISMATCH");
    expect(pendingFields(v1, v2)).toEqual(["due_date", "vendor_name", "total_amount"]);
  });

  it("never compares corrections: same extracted value carries even if the reviewer corrected it", () => {
    const decision = decideCarryOver(
      { valueNormalized: "5230.29", evidence: "Total Due: $5,230.29", gapReason: null, currentReviewId: "r1" },
      { valueNormalized: "5230.29", evidence: "Total Due: $5,230.29", gapReason: null },
      normalize(v1Text),
    );
    expect(decision).toEqual({ action: "carry", fromReviewId: "r1" });
  });
});

describe("decideCarryOver rules", () => {
  const prev: PreviousValue = { valueNormalized: "2025-09-14", evidence: "Issue Date: 2025-09-14", gapReason: null, currentReviewId: "r1" };
  const next = { valueNormalized: "2025-09-14", evidence: "Issue Date: 2025-09-14", gapReason: null };
  const gap = { valueNormalized: null, evidence: null, gapReason: "NOT_FOUND" } as const;

  it("no previous review -> pending", () => {
    expect(decideCarryOver({ ...prev, currentReviewId: null }, next, v2Normalized)).toEqual({ action: "pending", warnings: [] });
    expect(decideCarryOver(null, next, v2Normalized).action).toBe("pending");
  });
  it("evidence unchanged but model disagrees -> pending with warning", () => {
    const evidence = "Issue Date: 2025-09-14 or 2025-09-15";
    expect(decideCarryOver({ ...prev, evidence }, { ...next, evidence, valueNormalized: "2025-09-15" }, evidence)).toEqual({
      action: "pending",
      warnings: ["DISAGREES_WITH_PREVIOUS_REVIEW"],
    });
  });
  it("leaves gaps pending even when the reason is unchanged", () => {
    const previous = { ...gap, currentReviewId: "r2" };
    expect(decideCarryOver(previous, gap, v2Normalized)).toEqual({ action: "pending", warnings: [] });
    expect(decideCarryOver(previous, next, v2Normalized).action).toBe("pending");
    expect(decideCarryOver(prev, gap, v2Normalized).action).toBe("pending");
  });
  it("leaves a new passage pending when the old quote survives elsewhere", () => {
    const previous = { ...prev, evidence: "Current rent: $2,350.00", valueNormalized: "2350.00" };
    const next = { evidence: "Renewal rent: $2,350.00", valueNormalized: "2350.00", gapReason: null };
    const text = "Renewal rent: $2,350.00. Prior agreement text: Current rent: $2,350.00.";

    expect(decideCarryOver(previous, next, text)).toEqual({ action: "pending", warnings: [] });
  });
  it("can carry a review from an older version that stored normalized evidence", () => {
    const oldQuote = "Rent: $2,350.00 per month";
    const newQuote = "Rent: $2,350.00\nper month";
    const previous = { ...prev, evidence: oldQuote, valueNormalized: "2350.00" };
    const next = { evidence: newQuote, valueNormalized: "2350.00", gapReason: null };
    expect(decideCarryOver(previous, next, normalize(newQuote))).toEqual({ action: "carry", fromReviewId: "r1" });
  });
});
