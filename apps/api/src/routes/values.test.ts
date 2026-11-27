import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { claimJob, commitExtraction, createDocument, createVersion, listQueuedJobs, saveVersionText } from "@app/database";
import { startTestInfra, type TestInfra } from "@app/database/testing";
import { FIXTURE_RESPONSES, normalize, toRecords } from "@app/extraction";
import { fixturePdf, fixtureText } from "@app/extraction/testing";
import { FIELD_DEFINITIONS, type DocumentDetail, type DocumentSummary, type ValueDto } from "@app/shared";
import { buildApp } from "../app.js";
import { basicModelValidator } from "../models.js";

let infra: TestInfra;
let app: FastifyInstance;
const defaults = { provider: "fixture", model: "fixture" };

beforeAll(async () => {
  infra = await startTestInfra();
  app = await buildApp({ db: infra.db, defaultModel: defaults, validateModel: basicModelValidator(defaults, {}) });
});
afterAll(async () => {
  await app?.close();
  await infra?.stop();
});
beforeEach(() => infra.reset());

/** Seed the market report and commit its canned extraction, as the worker would. */
async function seedExtractedReport() {
  await createDocument(infra.db, {
    id: "doc-report-001",
    type: "market_report",
    title: "Report",
    pdf: fixturePdf("market-report-excerpt-001"),
    llmProvider: "fixture",
    llmModel: "fixture",
  });
  const [queued] = await listQueuedJobs(infra.db);
  const job = (await claimJob(infra.db, { ...queued!, workerId: "t", leaseMs: 10_000 }))!;
  const text = fixtureText("market-report-excerpt-001");
  const normalizedText = normalize(text);
  await saveVersionText(infra.db, job.versionId, { parsed: text, normalized: normalizedText });
  const output = FIXTURE_RESPONSES.find((r) => r.marker === "EASTPORT RENTAL MARKET REPORT")!.output;
  await commitExtraction(infra.db, {
    jobId: job.jobId,
    token: job.token,
    attemptId: job.attemptId,
    versionId: job.versionId,
    documentId: job.documentId,
    normalizedText,
    records: toRecords(FIELD_DEFINITIONS.market_report, output, text),
  });
}

const getDetail = async () => (await app.inject({ url: "/documents/doc-report-001" })).json<DocumentDetail>();
const field = (d: DocumentDetail, key: string) => d.version.values.find((v) => v.fieldKey === key)!;
const review = (id: string, body: unknown) =>
  app.inject({ method: "POST", url: `/values/${id}/review`, payload: body as object });

describe("read endpoints", () => {
  it("detail shows values beside evidence, the gap with its reason, and the document text", async () => {
    await seedExtractedReport();
    const d = await getDetail();
    expect(d.currentVersion).toMatchObject({ status: "extracted", version: 1 });
    expect(d.version.values).toHaveLength(6);
    expect(field(d, "vacancy_rate")).toMatchObject({
      valueNormalized: "4.2",
      evidence: "The overall vacancy rate declined to 4.2%",
      state: "pending",
    });
    expect(d.version.rawText).toContain(field(d, "vacancy_rate").evidence);
    expect(field(d, "median_household_income")).toMatchObject({
      valueNormalized: null,
      gapReason: "NOT_FOUND",
      state: "pending",
    });
    expect(d.progress).toEqual({ total: 6, pending: 6, approved: 0, corrected: 0, carriedOver: 0, gaps: 1 });
  });

  it("list and progress endpoints", async () => {
    await seedExtractedReport();
    const list = (await app.inject({ url: "/documents" })).json<DocumentSummary[]>();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "doc-report-001", currentVersion: { status: "extracted" }, progress: { pending: 6 } });
    const progress = (await app.inject({ url: "/documents/doc-report-001/progress" })).json();
    expect(progress).toMatchObject({ pending: 6, approved: 0, corrected: 0, carriedOver: 0, gaps: 1, status: "extracted" });
  });

  it("404s and version lookups", async () => {
    await seedExtractedReport();
    expect((await app.inject({ url: "/documents/nope" })).statusCode).toBe(404);
    expect((await app.inject({ url: "/documents/doc-report-001/versions/2" })).statusCode).toBe(404);
    expect((await app.inject({ url: "/documents/doc-report-001/versions/1" })).statusCode).toBe(200);
  });
});

describe("POST /values/:id/review", () => {
  it("approve and correct (annotation model: extracted value is kept)", async () => {
    await seedExtractedReport();
    const d = await getDetail();
    const approved = (await review(field(d, "vacancy_rate").id, { action: "approve" })).json<ValueDto>();
    expect(approved).toMatchObject({ state: "approved", effectiveValue: "4.2", review: { kind: "approved", origin: "human" } });

    const corrected = (
      await review(field(d, "average_rent_1br").id, { action: "correct", value: "1990.00", note: "per updated table" })
    ).json<ValueDto>();
    expect(corrected).toMatchObject({
      state: "corrected",
      valueNormalized: "1985.00",
      effectiveValue: "1990.00",
      review: { correctedValue: "1990.00", note: "per updated table" },
    });
    expect((await getDetail()).progress).toMatchObject({ pending: 4, approved: 1, corrected: 1 });
  });

  it("a gap can be confirmed absent or filled in", async () => {
    await seedExtractedReport();
    const gap = field(await getDetail(), "median_household_income");
    expect((await review(gap.id, { action: "approve" })).json<ValueDto>()).toMatchObject({ state: "approved", effectiveValue: null });
    expect((await review(gap.id, { action: "correct", value: "72000" })).json<ValueDto>()).toMatchObject({
      state: "corrected",
      effectiveValue: "72000",
      gapReason: "NOT_FOUND",
    });
  });

  it("validates input", async () => {
    await seedExtractedReport();
    const id = field(await getDetail(), "vacancy_rate").id;
    expect((await review(id, { action: "correct" })).statusCode).toBe(400);
    expect((await review(id, { action: "correct", value: "   " })).statusCode).toBe(400);
    expect((await review(id, { action: "delete" })).statusCode).toBe(400);
    expect((await review("00000000-0000-0000-0000-000000000000", { action: "approve" })).statusCode).toBe(404);
  });

  it("rejects reviews on an older version as soon as a new version is queued", async () => {
    await seedExtractedReport();
    const id = field(await getDetail(), "vacancy_rate").id;
    expect((await review(id, { action: "approve" })).statusCode).toBe(200);
    expect(await createVersion(infra.db, "doc-report-001", {
      pdf: fixturePdf("market-report-excerpt-001"),
      llmProvider: "fixture",
      llmModel: "fixture",
    })).toMatchObject({ ok: true });

    const response = await review(id, { action: "correct", value: "5.0" });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: "VERSION_READ_ONLY" });
    const history = (await app.inject({ url: "/documents/doc-report-001/versions/1" })).json<DocumentDetail>();
    expect(field(history, "vacancy_rate")).toMatchObject({ state: "approved", effectiveValue: "4.2" });
  });
});
