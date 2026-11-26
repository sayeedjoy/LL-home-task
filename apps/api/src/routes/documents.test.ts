import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { schema } from "@app/database";
import { startTestInfra, type TestInfra } from "@app/database/testing";
import { fixturePdf } from "@app/extraction/testing";
import type { DocumentDetail } from "@app/shared";
import { buildApp } from "../app.js";
import { basicModelValidator } from "../models.js";
import { upload } from "../testing.js";

let infra: TestInfra;
let app: FastifyInstance;
const defaults = { provider: "fixture", model: "fixture" };
const invoice = { name: "invoice-001.pdf", data: fixturePdf("invoice-001") };

beforeAll(async () => {
  infra = await startTestInfra();
  app = await buildApp({ db: infra.db, defaultModel: defaults, validateModel: basicModelValidator(defaults, {}) });
});
afterAll(async () => {
  await app?.close();
  await infra?.stop();
});
beforeEach(() => infra.reset());

describe("POST /documents", () => {
  it("returns 202 immediately with a queued version and writes the outbox row", async () => {
    const started = Date.now();
    const res = await upload(app, "/documents", { type: "invoice", title: "Inv" }, invoice);
    expect(res.statusCode).toBe(202);
    expect(Date.now() - started).toBeLessThan(2000);
    const body = res.json<DocumentDetail>();
    expect(body.currentVersion).toMatchObject({ version: 1, status: "queued", llmProvider: "fixture" });
    const jobs = await infra.db.select().from(schema.extractionJobs);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "queued", attempt: 1, dispatchSeq: 1 });
  });

  it("rejects bad uploads with 400", async () => {
    expect((await upload(app, "/documents", { type: "invoice" })).statusCode).toBe(400);
    expect((await upload(app, "/documents", { type: "receipt" }, invoice)).statusCode).toBe(400);
    const notPdf = await upload(app, "/documents", { type: "invoice" }, { name: "x.pdf", data: Buffer.from("hello") });
    expect(notPdf.statusCode).toBe(400);
    expect(notPdf.json().error).toBe("NOT_A_PDF");
  });

  it("rejects an unconfigured provider with MODEL_UNAVAILABLE", async () => {
    const res = await upload(app, "/documents", { type: "invoice", provider: "anthropic", model: "x" }, invoice);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("MODEL_UNAVAILABLE");
  });
});

describe("POST /documents/:id/versions", () => {
  async function createDoc() {
    return (await upload(app, "/documents", { type: "invoice" }, invoice)).json<DocumentDetail>().id;
  }

  it("409s while the current version is still queued, naming the version and status", async () => {
    const id = await createDoc();
    const res = await upload(app, `/documents/${id}/versions`, {}, invoice);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      error: "VERSION_IN_PROGRESS",
      details: { currentVersion: 1, status: "queued" },
    });
  });

  it("accepts a new version once the current one has finished", async () => {
    const id = await createDoc();
    await infra.db.update(schema.extractionJobs).set({ status: "succeeded" });
    const res = await upload(app, `/documents/${id}/versions`, {}, invoice);
    expect(res.statusCode).toBe(202);
    expect(res.json<DocumentDetail>().currentVersion).toMatchObject({ version: 2, status: "queued" });
  });

  it("concurrent version uploads: exactly one wins", async () => {
    const id = await createDoc();
    await infra.db.update(schema.extractionJobs).set({ status: "succeeded" });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => upload(app, `/documents/${id}/versions`, {}, invoice)),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([202, 409, 409, 409, 409]);
    expect(await infra.db.select().from(schema.documentVersions)).toHaveLength(2);
  });

  it("404s for an unknown document", async () => {
    expect((await upload(app, "/documents/nope/versions", {}, invoice)).statusCode).toBe(404);
  });
});
