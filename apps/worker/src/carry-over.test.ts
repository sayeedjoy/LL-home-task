import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addReview,
  createDocument,
  createVersion,
  getDocumentDetail,
  listQueuedJobs,
  schema,
} from "@app/database";
import { startTestInfra, type TestInfra } from "@app/database/testing";
import { fixturePdf } from "@app/extraction/testing";
import type { DocumentDetail } from "@app/shared";
import { processJob } from "./process-job.js";
import { envProviderFactory } from "./providers.js";

let infra: TestInfra;
beforeAll(async () => {
  infra = await startTestInfra();
});
afterAll(() => infra?.stop());
beforeEach(() => infra.reset());

/** Run every queued job to completion in-process (no Redis needed for this behaviour). */
async function drain() {
  for (const job of await listQueuedJobs(infra.db)) {
    await processJob(
      { db: infra.db, providers: envProviderFactory({}), workerId: "t", leaseMs: 10_000, heartbeatMs: 5_000 },
      job,
    );
  }
}

const detail = async (version?: number) => (await getDocumentDetail(infra.db, "doc-invoice-001", version))!;
const byField = (d: DocumentDetail) => Object.fromEntries(d.version.values.map((v) => [v.fieldKey, v]));

async function reviewV1() {
  await createDocument(infra.db, {
    id: "doc-invoice-001",
    type: "invoice",
    title: "Invoice",
    pdf: fixturePdf("invoice-001"),
    llmProvider: "fixture",
    llmModel: "fixture",
  });
  await drain();
  const v1 = byField(await detail());
  for (const field of ["invoice_number", "issue_date", "due_date", "total_amount"]) {
    await addReview(infra.db, { valueId: v1[field]!.id, kind: "approved" });
  }
  // One correction, to prove corrections carry over too.
  await addReview(infra.db, {
    valueId: v1.vendor_name!.id,
    kind: "corrected",
    correctedValue: "Meridian Office Supplies, LLC",
    note: "use legal name",
  });
  return v1;
}

describe("re-extraction of the revised invoice", () => {
  it("only due_date and total_amount need re-review; the rest carry over; v1 is untouched", async () => {
    const v1Before = await reviewV1();
    expect((await detail()).progress).toMatchObject({ pending: 0, approved: 4, corrected: 1 });

    const result = await createVersion(infra.db, "doc-invoice-001", {
      pdf: fixturePdf("invoice-001.v2"),
      llmProvider: "fixture",
      llmModel: "fixture",
    });
    expect(result.ok).toBe(true);
    await drain();

    const v2 = await detail();
    expect(v2.currentVersion).toMatchObject({ version: 2, status: "extracted" });
    const values = byField(v2);
    const pending = v2.version.values.filter((v) => v.state === "pending").map((v) => v.fieldKey);
    expect(pending).toEqual(["due_date", "total_amount"]);
    expect(v2.progress).toMatchObject({ total: 5, pending: 2, carriedOver: 3, approved: 0, corrected: 0 });

    // Changed values show what they were and how they were reviewed.
    expect(values.due_date).toMatchObject({
      valueNormalized: "2025-11-13",
      previous: { version: 1, valueNormalized: "2025-10-14", review: { kind: "approved" } },
    });
    expect(values.total_amount!.previous).toMatchObject({ valueNormalized: "5230.29" });

    // Carried-over correction keeps the corrected value and links to its source review.
    expect(values.vendor_name).toMatchObject({
      state: "carried_over",
      effectiveValue: "Meridian Office Supplies, LLC",
      review: { kind: "corrected", origin: "carried_over", note: "use legal name" },
    });
    const v1VendorReview = byField(await detail(1)).vendor_name!.review!;
    expect(v1VendorReview.kind).toBe("corrected");
    expect(values.vendor_name!.review!.carriedFromReviewId).toBe(v1VendorReview.id);
    expect(v1Before.vendor_name!.id).not.toBe(values.vendor_name!.id);

    // v1 is still fully queryable with its own reviews.
    const v1After = await detail(1);
    expect(v1After.version.version).toBe(1);
    expect(v1After.version.values.every((v) => v.state === "approved" || v.state === "corrected")).toBe(true);
    expect(v1After.version.text).toContain("Total Due: $5,230.29");
    expect(v2.versions.map((v) => v.version)).toEqual([2, 1]);
  });

  it("an unreviewed v1 value does not carry over", async () => {
    await createDocument(infra.db, {
      id: "doc-invoice-001",
      type: "invoice",
      title: "Invoice",
      pdf: fixturePdf("invoice-001"),
      llmProvider: "fixture",
      llmModel: "fixture",
    });
    await drain();
    await createVersion(infra.db, "doc-invoice-001", {
      pdf: fixturePdf("invoice-001.v2"),
      llmProvider: "fixture",
      llmModel: "fixture",
    });
    await drain();
    expect((await detail()).progress).toMatchObject({ pending: 5, carriedOver: 0 });
  });

  it("re-reviewing a carried-over value replaces its state but keeps history", async () => {
    await reviewV1();
    await createVersion(infra.db, "doc-invoice-001", {
      pdf: fixturePdf("invoice-001.v2"),
      llmProvider: "fixture",
      llmModel: "fixture",
    });
    await drain();
    const invoiceNumber = byField(await detail()).invoice_number!;
    await addReview(infra.db, { valueId: invoiceNumber.id, kind: "corrected", correctedValue: "INV-2025-0847-R" });
    expect(byField(await detail()).invoice_number).toMatchObject({ state: "corrected", effectiveValue: "INV-2025-0847-R" });
    expect(await infra.db.select().from(schema.reviews)).toHaveLength(5 + 3 + 1);
  });
});
