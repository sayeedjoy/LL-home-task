import { describe, expect, it } from "vitest";
import { FIELD_DEFINITIONS } from "@app/shared";
import { decideCarryOver, type PreviousValue } from "./carry-over.js";
import { FixtureProvider } from "./fixture-provider.js";
import { normalize } from "./normalize.js";
import { buildPrompt } from "./prompt.js";
import { parseLlmOutput, toRecords, type ExtractedRecord, type LlmOutput } from "./records.js";
import { fixtureText } from "./testing/fixtures.js";

const fields = FIELD_DEFINITIONS.invoice;
const v1Text = normalize(fixtureText("invoice-001"));
const v2Text = normalize(fixtureText("invoice-001.v2"));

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

function pendingFields(v1: ExtractedRecord[], v2: ExtractedRecord[], text = v2Text): string[] {
  return v2
    .filter((next) => {
      const prev = v1.find((p) => p.fieldKey === next.fieldKey)!;
      return decideCarryOver(reviewed(prev), next, text).action === "pending";
    })
    .map((r) => r.fieldKey);
}

describe("decideCarryOver on the revised invoice", () => {
  it("leaves exactly due_date and total_amount pending", async () => {
    const [v1, v2] = await Promise.all([extract(v1Text), extract(v2Text)]);
    expect(pendingFields(v1, v2)).toEqual(["due_date", "total_amount"]);
  });

  it("is independent of the model's quote boundaries in v2", async () => {
    const v1 = await extract(v1Text);
    // v2 quoted with maximal context everywhere, different from v1's quotes.
    const v2 = await extract(v2Text, () => ({
      fields: [
        { field: "invoice_number", value: "INV-2025-0847", evidence: "INVOICE (REVISED) Invoice Number: INV-2025-0847 Issue Date", reason: null },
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
      { valueNormalized: "5230.29", gapReason: null },
      v1Text,
    );
    expect(decision).toEqual({ action: "carry", fromReviewId: "r1" });
  });
});

describe("decideCarryOver rules", () => {
  const prev: PreviousValue = { valueNormalized: "2025-09-14", evidence: "Issue Date: 2025-09-14", gapReason: null, currentReviewId: "r1" };

  it("no previous review -> pending", () => {
    expect(decideCarryOver({ ...prev, currentReviewId: null }, { valueNormalized: "2025-09-14", gapReason: null }, v2Text)).toEqual({ action: "pending", warnings: [] });
    expect(decideCarryOver(null, { valueNormalized: "x", gapReason: null }, v2Text).action).toBe("pending");
  });
  it("evidence unchanged but model disagrees -> pending with warning", () => {
    expect(decideCarryOver(prev, { valueNormalized: "2025-09-15", gapReason: null }, v2Text)).toEqual({
      action: "pending",
      warnings: ["DISAGREES_WITH_PREVIOUS_REVIEW"],
    });
  });
  it("both gaps with the same reason carry; different reason or one gap does not", () => {
    const gap: PreviousValue = { valueNormalized: null, evidence: null, gapReason: "NOT_FOUND", currentReviewId: "r2" };
    expect(decideCarryOver(gap, { valueNormalized: null, gapReason: "NOT_FOUND" }, v2Text)).toEqual({ action: "carry", fromReviewId: "r2" });
    expect(decideCarryOver(gap, { valueNormalized: null, gapReason: "EVIDENCE_NOT_IN_TEXT" }, v2Text).action).toBe("pending");
    expect(decideCarryOver(gap, { valueNormalized: "1", gapReason: null }, v2Text).action).toBe("pending");
    expect(decideCarryOver(prev, { valueNormalized: null, gapReason: "NOT_FOUND" }, v2Text).action).toBe("pending");
  });
});
