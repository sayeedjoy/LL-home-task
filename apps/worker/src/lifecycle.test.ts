import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import {
  claimJob,
  commitExtraction,
  createDocument,
  retryCurrentVersion,
  schema,
  sweepExpiredLeases,
} from "@app/database";
import { startTestInfra, type TestInfra } from "@app/database/testing";
import { FixtureProvider, LlmError, type LlmProvider } from "@app/extraction";
import { fixturePdf } from "@app/extraction/testing";
import type { WorkerConfig } from "./config.js";
import { processJob } from "./process-job.js";
import { envProviderFactory, type ProviderFactory } from "./providers.js";
import { startWorker, type WorkerRuntime } from "./runtime.js";

let infra: TestInfra;
let redis: Redis;
const runtimes: WorkerRuntime[] = [];
const children: ChildProcess[] = [];

beforeAll(async () => {
  infra = await startTestInfra({ redis: true });
  redis = new Redis(infra.redisUrl);
});
afterAll(async () => {
  redis?.disconnect();
  await infra?.stop();
});
beforeEach(async () => {
  await infra.reset();
  await redis.flushall();
});
afterEach(async () => {
  for (const c of children.splice(0)) c.kill("SIGKILL");
  await Promise.all(runtimes.splice(0).map((r) => r.stop()));
});

const config = (overrides: Partial<WorkerConfig> = {}): WorkerConfig => ({
  databaseUrl: infra.databaseUrl,
  redisUrl: infra.redisUrl,
  workerId: `test-${Math.random().toString(16).slice(2, 8)}`,
  leaseMs: 1_500,
  heartbeatMs: 300,
  dispatchIntervalMs: 200,
  sweepIntervalMs: 200,
  concurrency: 2,
  ...overrides,
});

function start(providers: ProviderFactory = envProviderFactory({}), overrides: Partial<WorkerConfig> = {}) {
  const runtime = startWorker(config(overrides), providers, process.env.DEBUG_WORKER ? {} : { log: () => {} });
  runtimes.push(runtime);
  return runtime;
}

async function seedInvoice(id = "doc-invoice-001") {
  await createDocument(infra.db, {
    id,
    type: "invoice",
    title: "Invoice",
    pdf: fixturePdf("invoice-001"),
    llmProvider: "fixture",
    llmModel: "fixture",
  });
  const [job] = await infra.db.select().from(schema.extractionJobs);
  return job!;
}

const job = async () => (await infra.db.select().from(schema.extractionJobs))[0]!;
const values = () => infra.db.select().from(schema.extractedValues);
const attempts = () => infra.db.select().from(schema.extractionAttempts).orderBy(schema.extractionAttempts.startedAt);

async function waitFor<T>(fn: () => Promise<T>, predicate: (v: T) => boolean, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (predicate(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting; last value: ${JSON.stringify(value)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const providerOf = (p: LlmProvider): ProviderFactory => () => p;

describe("happy path", () => {
  it("upload → dispatch → claim → extract → commit, with prompt and raw response stored", async () => {
    await seedInvoice();
    start();
    const done = await waitFor(job, (j) => j.status === "succeeded");
    expect(done).toMatchObject({ attemptToken: null, leaseExpiresAt: null, lastError: null });
    expect(await values()).toHaveLength(5);
    const [attempt] = await attempts();
    expect(attempt).toMatchObject({ outcome: "succeeded" });
    expect(attempt!.prompt).toMatchObject({ provider: "fixture" });
    expect(attempt!.rawResponse).toMatchObject({ provider: "fixture" });
    const [version] = await infra.db.select().from(schema.documentVersions);
    expect(version!.normalizedText).toContain("Total Due: $5,230.29");
  });
});

describe("crash recovery", () => {
  it("SIGKILL mid-LLM-call + FLUSHALL + restart: completes without manual action", async () => {
    await seedInvoice();
    // A real worker process whose "LLM" takes 60s, so it is guaranteed to be mid-call when killed.
    const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: {
        ...process.env,
        DATABASE_URL: infra.databaseUrl,
        REDIS_URL: infra.redisUrl,
        FIXTURE_DELAY_MS: "60000",
        LEASE_MS: "1500",
        HEARTBEAT_MS: "300",
        DISPATCH_INTERVAL_MS: "200",
        SWEEP_INTERVAL_MS: "200",
      },
      stdio: "ignore",
    });
    children.push(child);
    await waitFor(job, (j) => j.status === "running", 30_000);

    child.kill("SIGKILL");
    await redis.flushall();

    start();
    const done = await waitFor(job, (j) => j.status === "succeeded", 30_000);
    expect(done.attempt).toBe(2);
    expect(await values()).toHaveLength(5);
    expect((await attempts()).map((a) => a.outcome)).toEqual(["abandoned", "succeeded"]);
  }, 60_000);

  it("FLUSHALL while queued: the dispatcher rebuilds the queue from Postgres", async () => {
    await seedInvoice();
    await redis.flushall();
    start();
    await waitFor(job, (j) => j.status === "succeeded");
    expect(await values()).toHaveLength(5);
  });
});

describe("fencing and idempotency", () => {
  it("a stale worker (lease expired, job re-claimed) cannot commit", async () => {
    const seeded = await seedInvoice();
    const stale = await claimJob(infra.db, { jobId: seeded.id, dispatchSeq: 1, workerId: "stale", leaseMs: 300 });
    expect(stale).not.toBeNull();
    await new Promise((r) => setTimeout(r, 500));
    expect(await sweepExpiredLeases(infra.db)).toBe(1);
    expect(await job()).toMatchObject({ status: "queued", attempt: 2, dispatchSeq: 2, attemptToken: null });

    // The stale worker wakes up and tries to commit fabricated results.
    const committed = await commitExtraction(infra.db, {
      jobId: stale!.jobId,
      token: stale!.token,
      attemptId: stale!.attemptId,
      versionId: stale!.versionId,
      documentId: stale!.documentId,
      normalizedText: "x",
      records: [
        {
          fieldKey: "invoice_number",
          fieldType: "string",
          valueRaw: "STALE",
          valueNormalized: "STALE",
          evidence: "x",
          gapReason: null,
          gapDetail: null,
          warnings: [],
        },
      ],
    });
    expect(committed).toBe(false);
    expect(await values()).toHaveLength(0);

    start();
    await waitFor(job, (j) => j.status === "succeeded");
    const rows = await values();
    expect(rows).toHaveLength(5);
    expect(rows.find((v) => v.fieldKey === "invoice_number")!.valueNormalized).toBe("INV-2025-0847");
  });

  it("a stale delivery of an old dispatch_seq is a no-op", async () => {
    const seeded = await seedInvoice();
    await infra.db.update(schema.extractionJobs).set({ dispatchSeq: 2 });
    const outcome = await processJob(
      { db: infra.db, providers: envProviderFactory({}), workerId: "w", leaseMs: 1000, heartbeatMs: 300 },
      { jobId: seeded.id, dispatchSeq: 1 },
    );
    expect(outcome).toBe("not_claimed");
    expect(await job()).toMatchObject({ status: "queued" });
  });

  it("re-delivering a completed job changes nothing (values, reviews)", async () => {
    const seeded = await seedInvoice();
    start();
    await waitFor(job, (j) => j.status === "succeeded");
    const [first] = await values();
    await infra.db.insert(schema.reviews).values({ valueId: first!.id, kind: "approved" });

    const deps = { db: infra.db, providers: envProviderFactory({}), workerId: "w", leaseMs: 1000, heartbeatMs: 300 };
    for (const seq of [1, 2]) {
      expect(await processJob(deps, { jobId: seeded.id, dispatchSeq: seq })).toBe("not_claimed");
    }
    expect(await values()).toHaveLength(5);
    expect(await infra.db.select().from(schema.reviews)).toHaveLength(1);
  });
});

describe("failures are states", () => {
  it("a provider that keeps failing → failed after 3 attempts, then manual retry succeeds", async () => {
    await seedInvoice();
    let broken = true;
    const flaky: LlmProvider = {
      id: "fixture",
      complete: async (req) => {
        if (broken) throw new LlmError("503 overloaded", true, { status: 503 });
        return new FixtureProvider().complete(req);
      },
    };
    start(providerOf(flaky));
    const failed = await waitFor(job, (j) => j.status === "failed");
    expect(failed).toMatchObject({ attempt: 3, failureKind: "retryable" });
    expect(failed.lastError).toContain("gave up after 3 attempts");
    const tries = await attempts();
    expect(tries.map((a) => a.outcome)).toEqual(["failed", "failed", "failed"]);
    expect(tries[0]!.rawResponse).toEqual({ status: 503 });

    broken = false;
    expect(await retryCurrentVersion(infra.db, "doc-invoice-001")).toEqual({ ok: true });
    expect(await job()).toMatchObject({ status: "queued", attempt: 1, dispatchSeq: 4, lastError: null });
    await waitFor(job, (j) => j.status === "succeeded");
    expect(await values()).toHaveLength(5);
  });

  it("an unparseable PDF fails immediately as terminal (no automatic retries)", async () => {
    await createDocument(infra.db, {
      id: "bad",
      type: "invoice",
      title: "bad",
      pdf: Buffer.from("%PDF-1.4 garbage"),
      llmProvider: "fixture",
      llmModel: "fixture",
    });
    start();
    const failed = await waitFor(job, (j) => j.status === "failed");
    expect(failed).toMatchObject({ attempt: 1, failureKind: "terminal" });
    expect(failed.lastError).toContain("could not parse PDF");
  });

  it("an invalid LLM response is retried and its raw response kept", async () => {
    await seedInvoice();
    let calls = 0;
    const sloppy: LlmProvider = {
      id: "fixture",
      complete: async (req) => (++calls === 1 ? { output: { nope: true }, raw: { nope: true } } : new FixtureProvider().complete(req)),
    };
    start(providerOf(sloppy));
    await waitFor(job, (j) => j.status === "succeeded");
    const tries = await attempts();
    expect(tries.map((a) => a.outcome)).toEqual(["failed", "succeeded"]);
    expect(tries[0]!.rawResponse).toEqual({ nope: true });
    expect(tries[0]!.error).toContain("did not match the output schema");
  });

  it("retry is rejected unless the job failed", async () => {
    await seedInvoice();
    expect(await retryCurrentVersion(infra.db, "doc-invoice-001")).toMatchObject({ ok: false, error: "NOT_FAILED" });
  });
});

describe("heartbeat", () => {
  it("a long extraction keeps its lease past leaseMs as long as it heartbeats", async () => {
    await seedInvoice();
    start(providerOf(new FixtureProvider({ delayMs: 3_000 })), { leaseMs: 1_000, heartbeatMs: 200 });
    const done = await waitFor(job, (j) => j.status === "succeeded");
    expect(done.attempt).toBe(1);
    expect((await attempts()).map((a) => a.outcome)).toEqual(["succeeded"]);
  });

  it("a worker whose lease was revoked aborts its LLM call instead of finishing it", async () => {
    const seeded = await seedInvoice();
    let aborted = false;
    const slow: LlmProvider = {
      id: "fixture",
      complete: (req) =>
        new Promise((_, reject) => {
          req.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new LlmError("aborted", true));
          });
        }),
    };
    const run = processJob(
      { db: infra.db, providers: providerOf(slow), workerId: "w", leaseMs: 5_000, heartbeatMs: 100 },
      { jobId: seeded.id, dispatchSeq: 1 },
    );
    await waitFor(job, (j) => j.status === "running");
    // Simulate the sweeper having revoked this attempt.
    await infra.db
      .update(schema.extractionJobs)
      .set({ status: "queued", attemptToken: null, leaseExpiresAt: null, dispatchSeq: 2 })
      .where(eq(schema.extractionJobs.id, seeded.id));
    expect(await run).toBe("abandoned");
    expect(aborted).toBe(true);
    expect((await attempts())[0]!.outcome).toBe("abandoned");
  });
});
