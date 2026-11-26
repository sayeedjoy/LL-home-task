import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { startTestInfra, type TestInfra } from "./testing/containers.js";
import {
  documentVersions,
  documents,
  extractedValues,
  extractionAttempts,
  extractionJobs,
} from "./schema.js";

let infra: TestInfra;
beforeAll(async () => {
  infra = await startTestInfra();
}, 120_000);
afterAll(async () => {
  await infra?.stop();
});
beforeEach(async () => {
  await infra.reset();
});

async function seedAttempt() {
  const { db } = infra;
  await db.insert(documents).values({ id: "doc-1", type: "invoice", title: "t" });
  const [version] = await db
    .insert(documentVersions)
    .values({ documentId: "doc-1", version: 1, pdf: Buffer.from("%PDF-"), pdfSha256: "x" })
    .returning();
  const [job] = await db
    .insert(extractionJobs)
    .values({ documentVersionId: version!.id, llmProvider: "fixture", llmModel: "fixture" })
    .returning();
  const [attempt] = await db
    .insert(extractionAttempts)
    .values({
      jobId: job!.id,
      dispatchSeq: 1,
      attempt: 1,
      attemptToken: randomUUID(),
      workerId: "w",
      llmProvider: "fixture",
      llmModel: "fixture",
    })
    .returning();
  return { versionId: version!.id, attemptId: attempt!.id };
}

describe("schema constraints", () => {
  it("rejects a second value for the same version and field", async () => {
    const { versionId, attemptId } = await seedAttempt();
    const row = {
      documentVersionId: versionId,
      extractionAttemptId: attemptId,
      fieldKey: "invoice_number",
      fieldType: "string",
      valueRaw: "INV-1",
      valueNormalized: "INV-1",
      evidence: "Invoice Number: INV-1",
    };
    await infra.db.insert(extractedValues).values(row);
    await expect(infra.db.insert(extractedValues).values(row)).rejects.toThrow();
  });

  it("rejects a non-gap value without evidence, and a gap that carries a value", async () => {
    const { versionId, attemptId } = await seedAttempt();
    const base = { documentVersionId: versionId, extractionAttemptId: attemptId, fieldType: "string" };
    await expect(
      infra.db.insert(extractedValues).values({ ...base, fieldKey: "a", valueNormalized: "x" }),
    ).rejects.toThrow();
    await expect(
      infra.db
        .insert(extractedValues)
        .values({ ...base, fieldKey: "b", valueNormalized: "x", gapReason: "NOT_FOUND" }),
    ).rejects.toThrow();
    await infra.db.insert(extractedValues).values({ ...base, fieldKey: "c", gapReason: "NOT_FOUND" });
  });

  it("round-trips PDF bytes", async () => {
    await seedAttempt();
    const [v] = await infra.db.select().from(documentVersions);
    expect(v!.pdf.toString()).toBe("%PDF-");
  });
});

describe("seedFixtures", () => {
  it("seeds version 1 of each fixture, idempotently", async () => {
    const { seedFixtures } = await import("./seed.js");
    const { fileURLToPath } = await import("node:url");
    const dir = fileURLToPath(new URL("../../../docs/take-home-assignment/fixtures", import.meta.url));
    const model = { provider: "fixture", model: "fixture" };
    expect((await seedFixtures(infra.db, dir, model)).map((r) => r.created)).toEqual([true, true, true]);
    expect((await seedFixtures(infra.db, dir, model)).map((r) => r.created)).toEqual([false, false, false]);
    expect(await infra.db.select().from(documentVersions)).toHaveLength(3);
    expect(await infra.db.select().from(extractionJobs)).toHaveLength(3);
  });
});
