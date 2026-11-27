import { describe, expect, it } from "vitest";
import { FIELD_DEFINITIONS } from "@app/shared";
import { FixtureProvider } from "./fixture-provider.js";
import { buildPrompt } from "./prompt.js";
import { parseLlmOutput, toRecords, type LlmOutput } from "./records.js";
import { fixtureText, type FixtureName } from "./testing/fixtures.js";

const CASES: [FixtureName, keyof typeof FIELD_DEFINITIONS][] = [
  ["invoice-001", "invoice"],
  ["invoice-001.v2", "invoice"],
  ["lease-excerpt-001", "lease"],
  ["market-report-excerpt-001", "market_report"],
];

async function extractFixture(name: FixtureName, type: keyof typeof FIELD_DEFINITIONS, provider = new FixtureProvider()) {
  const text = fixtureText(name);
  const fields = FIELD_DEFINITIONS[type];
  const prompt = buildPrompt(type, fields, text);
  const { output } = await provider.complete({ model: "fixture", ...prompt });
  const parsed = parseLlmOutput(output);
  if (!parsed.ok) throw new Error(parsed.error);
  return toRecords(fields, parsed.output, text);
}

describe("toRecords with the canned fixture responses", () => {
  it.each(CASES)("%s: every canned value survives validation", async (name, type) => {
    const records = await extractFixture(name, type);
    expect(records.map((r) => r.fieldKey)).toEqual(FIELD_DEFINITIONS[type].map((f) => f.field));
    const gaps = records.filter((r) => r.gapReason).map((r) => r.fieldKey);
    expect(gaps).toEqual(type === "market_report" ? ["median_household_income"] : []);
  });

  it("median_household_income is a NOT_FOUND gap with the model's reason", async () => {
    const records = await extractFixture("market-report-excerpt-001", "market_report");
    const income = records.find((r) => r.fieldKey === "median_household_income")!;
    expect(income).toMatchObject({ valueNormalized: null, valueRaw: null, gapReason: "NOT_FOUND" });
    expect(income.gapDetail).toContain("household income");
  });
});

describe("toRecords hallucination defenses", () => {
  const lease = fixtureText("lease-excerpt-001");
  const fields = FIELD_DEFINITIONS.lease;
  const only = (f: LlmOutput["fields"][number]) => toRecords(fields, { fields: [f] }, lease);

  it("fabricated quote → EVIDENCE_NOT_IN_TEXT, value dropped", () => {
    const [rent] = only({ field: "tenant_name", value: "John Smith", evidence: "between Harborview and John Smith" });
    expect(rent).toMatchObject({ gapReason: "EVIDENCE_NOT_IN_TEXT", valueNormalized: null, evidence: null });
  });
  it("fields the model omits → MISSING_FROM_RESPONSE, one record per field", () => {
    const records = only({ field: "tenant_name", value: "Dana Okafor", evidence: "Dana Okafor" });
    expect(records).toHaveLength(5);
    expect(records.slice(1).every((r) => r.gapReason === "MISSING_FROM_RESPONSE")).toBe(true);
  });
  it("value without evidence → EMPTY_EVIDENCE", () => {
    expect(only({ field: "tenant_name", value: "Dana Okafor", evidence: null })[0]!.gapReason).toBe("EMPTY_EVIDENCE");
  });
  it("real quote that does not state the value → VALUE_EVIDENCE_MISMATCH", () => {
    const [, , , start] = toRecords(
      fields,
      { fields: [{ field: "lease_start", value: "2025-03-01", evidence: "ending on February 28, 2027" }] },
      lease,
    );
    expect(start!.gapReason).toBe("VALUE_EVIDENCE_MISMATCH");
  });
  it("unknown fields in the response are ignored", () => {
    const records = only({ field: "landlord_name", value: "Harborview Residential LP", evidence: "Harborview" });
    expect(records.map((r) => r.fieldKey)).not.toContain("landlord_name");
  });
  it("preserves the exact evidence, including a line break from the PDF", () => {
    const evidence = "monthly rent of $2,350.00, due on\nthe first";
    const [, rent] = toRecords(
      fields,
      { fields: [{ field: "monthly_rent", value: "2350", evidence }] },
      lease,
    );
    expect(rent).toMatchObject({ evidence, valueNormalized: "2350.00", gapReason: null });
    expect(lease).toContain(evidence);
  });
  it("drops a quote whose punctuation was rewritten by the model", () => {
    const [tenant] = toRecords(
      fields,
      { fields: [{ field: "tenant_name", value: "Dana Okafor", evidence: "Dana Okafor (“Tenant”)" }] },
      fixtureText("lease-excerpt-001"),
    );
    expect(tenant).toMatchObject({ evidence: null, valueNormalized: null, gapReason: "EVIDENCE_NOT_IN_TEXT" });
  });
  it("ambiguous quote is kept with a warning", () => {
    const v2 = fixtureText("invoice-001.v2");
    const [, issue] = toRecords(
      FIELD_DEFINITIONS.invoice,
      { fields: [{ field: "issue_date", value: "2025-09-14", evidence: "2025-09-14" }] },
      v2,
    );
    expect(issue).toMatchObject({ valueNormalized: "2025-09-14", warnings: ["AMBIGUOUS_EVIDENCE"] });
  });
  it("KNOWN LIMITATION: a real but unrelated quote for an absent field passes validation", async () => {
    // A model attaching the 2-bedroom rent to median_household_income cannot be caught by
    // existence + derivation checks. It stays a pending value for the human reviewer.
    const provider = new FixtureProvider({
      respond: () => ({
        fields: [{ field: "median_household_income", value: "2540", evidence: "Two-bedroom units averaged $2,540", reason: null }],
      }),
    });
    const records = await extractFixture("market-report-excerpt-001", "market_report", provider);
    expect(records.find((r) => r.fieldKey === "median_household_income")).toMatchObject({
      valueNormalized: "2540.00",
      gapReason: null,
    });
  });
});

describe("parseLlmOutput", () => {
  it("rejects a malformed response", () => {
    expect(parseLlmOutput({ values: [] }).ok).toBe(false);
    expect(parseLlmOutput("not json").ok).toBe(false);
  });
});

describe("buildPrompt", () => {
  it("lists every field and embeds the document", () => {
    const p = buildPrompt("invoice", FIELD_DEFINITIONS.invoice, "DOC TEXT");
    expect(p.fields).toEqual(FIELD_DEFINITIONS.invoice.map((f) => f.field));
    expect(p.user).toContain("DOC TEXT");
    expect(p.user).toContain("total_amount (money)");
  });
});
