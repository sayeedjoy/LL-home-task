import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { decideCarryOver, type ExtractedRecord } from "@app/extraction";
import type { DocumentType, ValueWarning } from "@app/shared";
import type { Executor } from "../client.js";
import {
  documentVersions,
  documents,
  extractedValues,
  extractionAttempts,
  extractionJobs,
  reviews,
} from "../schema.js";

/** Automatic attempts per job before it becomes `failed` (manual retry resets the budget). */
export const MAX_ATTEMPTS = 3;

const leaseUntil = (leaseMs: number) => sql`now() + make_interval(secs => ${leaseMs / 1000})`;

// ---------- dispatch ----------

/** Queued jobs to mirror into Redis. The outbox read: Postgres decides what work exists. */
export async function listQueuedJobs(db: Executor, limit = 100) {
  return db
    .select({ jobId: extractionJobs.id, dispatchSeq: extractionJobs.dispatchSeq })
    .from(extractionJobs)
    .where(eq(extractionJobs.status, "queued"))
    .orderBy(extractionJobs.updatedAt)
    .limit(limit);
}

// ---------- claim / heartbeat ----------

export interface ClaimedJob {
  jobId: string;
  attemptId: string;
  token: string;
  attempt: number;
  dispatchSeq: number;
  versionId: string;
  documentId: string;
  documentType: DocumentType;
  llmProvider: string;
  llmModel: string;
  pdf: Buffer;
}

/**
 * Atomically take ownership of a queued job. Only one caller can win, and only for the dispatch it
 * was enqueued for, so duplicate or stale BullMQ deliveries are harmless no-ops (returns null).
 */
export async function claimJob(
  db: Executor,
  input: { jobId: string; dispatchSeq: number; workerId: string; leaseMs: number },
): Promise<ClaimedJob | null> {
  return db.transaction(async (tx) => {
    const [job] = await tx
      .update(extractionJobs)
      .set({
        status: "running",
        attemptToken: sql`gen_random_uuid()`,
        workerId: input.workerId,
        heartbeatAt: sql`now()`,
        leaseExpiresAt: leaseUntil(input.leaseMs),
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(extractionJobs.id, input.jobId),
          eq(extractionJobs.status, "queued"),
          eq(extractionJobs.dispatchSeq, input.dispatchSeq),
        ),
      )
      .returning();
    if (!job) return null;

    const [attempt] = await tx
      .insert(extractionAttempts)
      .values({
        jobId: job.id,
        dispatchSeq: job.dispatchSeq,
        attempt: job.attempt,
        attemptToken: job.attemptToken!,
        workerId: input.workerId,
        llmProvider: job.llmProvider,
        llmModel: job.llmModel,
      })
      .returning({ id: extractionAttempts.id });

    const [version] = await tx
      .select({
        id: documentVersions.id,
        documentId: documentVersions.documentId,
        pdf: documentVersions.pdf,
        type: documents.type,
      })
      .from(documentVersions)
      .innerJoin(documents, eq(documents.id, documentVersions.documentId))
      .where(eq(documentVersions.id, job.documentVersionId));

    return {
      jobId: job.id,
      attemptId: attempt!.id,
      token: job.attemptToken!,
      attempt: job.attempt,
      dispatchSeq: job.dispatchSeq,
      versionId: version!.id,
      documentId: version!.documentId,
      documentType: version!.type,
      llmProvider: job.llmProvider,
      llmModel: job.llmModel,
      pdf: version!.pdf,
    };
  });
}

/** Extend the lease. Returns false when this attempt no longer owns the job: stop working. */
export async function heartbeat(
  db: Executor,
  input: { jobId: string; token: string; leaseMs: number },
): Promise<boolean> {
  const rows = await db
    .update(extractionJobs)
    .set({ heartbeatAt: sql`now()`, leaseExpiresAt: leaseUntil(input.leaseMs) })
    .where(
      and(
        eq(extractionJobs.id, input.jobId),
        eq(extractionJobs.attemptToken, input.token),
        eq(extractionJobs.status, "running"),
      ),
    )
    .returning({ id: extractionJobs.id });
  return rows.length > 0;
}

// ---------- attempt bookkeeping (not fenced: the attempt row belongs to its token) ----------

export async function recordAttemptIo(
  db: Executor,
  token: string,
  io: { prompt?: unknown; rawResponse?: unknown },
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (io.prompt !== undefined) set.prompt = io.prompt;
  if (io.rawResponse !== undefined) set.rawResponse = io.rawResponse;
  if (Object.keys(set).length === 0) return;
  await db.update(extractionAttempts).set(set).where(eq(extractionAttempts.attemptToken, token));
}

export async function markAttemptAbandoned(db: Executor, token: string, reason: string): Promise<void> {
  await db
    .update(extractionAttempts)
    .set({ outcome: "abandoned", error: reason, finishedAt: sql`now()` })
    .where(and(eq(extractionAttempts.attemptToken, token), eq(extractionAttempts.outcome, "running")));
}

/** Parsed text is a pure function of the PDF bytes, so writing it is idempotent. */
export async function saveVersionText(
  db: Executor,
  versionId: string,
  text: { parsed: string; normalized: string },
): Promise<void> {
  await db
    .update(documentVersions)
    .set({ parsedText: text.parsed, normalizedText: text.normalized })
    .where(eq(documentVersions.id, versionId));
}

// ---------- the fenced commit ----------

/** Lock the job only if this attempt still owns it and its lease has not expired. */
async function lockOwnedJob(tx: Executor, jobId: string, token: string) {
  const [job] = await tx
    .select({ id: extractionJobs.id })
    .from(extractionJobs)
    .where(
      and(
        eq(extractionJobs.id, jobId),
        eq(extractionJobs.attemptToken, token),
        eq(extractionJobs.status, "running"),
        sql`${extractionJobs.leaseExpiresAt} > now()`,
      ),
    )
    .for("update");
  return job ?? null;
}

/**
 * Persist extraction results, apply review carry-over and mark the job succeeded — all in one
 * transaction, and only if `token` still owns the job. A stale worker (lease expired, job
 * re-claimed) gets `false` and writes nothing.
 */
export async function commitExtraction(
  db: Executor,
  input: {
    jobId: string;
    token: string;
    attemptId: string;
    versionId: string;
    documentId: string;
    normalizedText: string;
    records: ExtractedRecord[];
  },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await lockOwnedJob(tx, input.jobId, input.token))) return false;

    const previous = await loadPreviousReviewedValues(tx, input.documentId, input.versionId);

    for (const record of input.records) {
      const prev = previous.get(record.fieldKey) ?? null;
      const decision = decideCarryOver(prev, record, input.normalizedText);
      const warnings: ValueWarning[] = [
        ...record.warnings,
        ...(decision.action === "pending" ? decision.warnings : []),
      ];
      const [inserted] = await tx
        .insert(extractedValues)
        .values({
          documentVersionId: input.versionId,
          extractionAttemptId: input.attemptId,
          fieldKey: record.fieldKey,
          fieldType: record.fieldType,
          valueRaw: record.valueRaw,
          valueNormalized: record.valueNormalized,
          evidence: record.evidence,
          gapReason: record.gapReason,
          gapDetail: record.gapDetail,
          warnings,
          previousValueId: prev?.valueId ?? null,
        })
        .onConflictDoNothing({ target: [extractedValues.documentVersionId, extractedValues.fieldKey] })
        .returning({ id: extractedValues.id });

      if (inserted && decision.action === "carry" && prev?.review) {
        await tx.insert(reviews).values({
          valueId: inserted.id,
          kind: prev.review.kind,
          correctedValue: prev.review.correctedValue,
          note: prev.review.note,
          origin: "carried_over",
          carriedFromReviewId: decision.fromReviewId,
        });
      }
    }

    await tx
      .update(extractionJobs)
      .set({
        status: "succeeded",
        attemptToken: null,
        leaseExpiresAt: null,
        lastError: null,
        failureKind: null,
        updatedAt: sql`now()`,
      })
      .where(eq(extractionJobs.id, input.jobId));
    await tx
      .update(extractionAttempts)
      .set({ outcome: "succeeded", finishedAt: sql`now()` })
      .where(eq(extractionAttempts.id, input.attemptId));
    return true;
  });
}

/**
 * Values of the latest *successfully extracted* earlier version, each with its current review.
 * (If v2 failed and v3 arrives, v3 inherits from v1.)
 */
async function loadPreviousReviewedValues(tx: Executor, documentId: string, versionId: string) {
  const [current] = await tx
    .select({ version: documentVersions.version })
    .from(documentVersions)
    .where(eq(documentVersions.id, versionId));
  const [prevVersion] = await tx
    .select({ id: documentVersions.id })
    .from(documentVersions)
    .innerJoin(extractionJobs, eq(extractionJobs.documentVersionId, documentVersions.id))
    .where(
      and(
        eq(documentVersions.documentId, documentId),
        lt(documentVersions.version, current!.version),
        eq(extractionJobs.status, "succeeded"),
      ),
    )
    .orderBy(desc(documentVersions.version))
    .limit(1);

  type Prev = {
    valueId: string;
    valueNormalized: string | null;
    evidence: string | null;
    gapReason: ExtractedRecord["gapReason"];
    currentReviewId: string | null;
    review: typeof reviews.$inferSelect | null;
  };
  const out = new Map<string, Prev>();
  if (!prevVersion) return out;

  const values = await tx
    .select()
    .from(extractedValues)
    .where(eq(extractedValues.documentVersionId, prevVersion.id));
  const latest = await latestReviews(
    tx,
    values.map((v) => v.id),
  );
  for (const v of values) {
    const review = latest.get(v.id) ?? null;
    out.set(v.fieldKey, {
      valueId: v.id,
      valueNormalized: v.valueNormalized,
      evidence: v.evidence,
      gapReason: v.gapReason,
      currentReviewId: review?.id ?? null,
      review,
    });
  }
  return out;
}

/** Current (latest) review per value. */
export async function latestReviews(db: Executor, valueIds: string[]) {
  const out = new Map<string, typeof reviews.$inferSelect>();
  if (valueIds.length === 0) return out;
  const rows = await db
    .selectDistinctOn([reviews.valueId])
    .from(reviews)
    .where(inArray(reviews.valueId, valueIds))
    .orderBy(reviews.valueId, desc(reviews.createdAt), desc(reviews.id));
  for (const r of rows) out.set(r.valueId, r);
  return out;
}

// ---------- failures ----------

/**
 * Record a failed attempt (fenced). Retryable errors requeue with a new dispatch_seq until the
 * attempt budget is spent; terminal errors (unparseable PDF) fail immediately. Either way the
 * outcome is visible in Postgres. Returns false if this attempt no longer owns the job.
 */
export async function recordFailure(
  db: Executor,
  input: { jobId: string; token: string; error: string; retryable: boolean; rawResponse?: unknown },
): Promise<"requeued" | "failed" | "not_owner"> {
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select({ attempt: extractionJobs.attempt })
      .from(extractionJobs)
      .where(
        and(
          eq(extractionJobs.id, input.jobId),
          eq(extractionJobs.attemptToken, input.token),
          eq(extractionJobs.status, "running"),
        ),
      )
      .for("update");
    await tx
      .update(extractionAttempts)
      .set({
        outcome: "failed",
        error: input.error,
        finishedAt: sql`now()`,
        ...(input.rawResponse !== undefined ? { rawResponse: input.rawResponse } : {}),
      })
      .where(eq(extractionAttempts.attemptToken, input.token));
    if (!job) return "not_owner";

    const requeue = input.retryable && job.attempt < MAX_ATTEMPTS;
    await tx
      .update(extractionJobs)
      .set(
        requeue
          ? {
              status: "queued",
              attempt: sql`${extractionJobs.attempt} + 1`,
              dispatchSeq: sql`${extractionJobs.dispatchSeq} + 1`,
              attemptToken: null,
              leaseExpiresAt: null,
              workerId: null,
              lastError: `attempt ${job.attempt} failed, retrying: ${input.error}`,
              failureKind: "retryable",
              updatedAt: sql`now()`,
            }
          : {
              status: "failed",
              attemptToken: null,
              leaseExpiresAt: null,
              workerId: null,
              lastError: input.retryable
                ? `gave up after ${job.attempt} attempts: ${input.error}`
                : input.error,
              failureKind: input.retryable ? "retryable" : "terminal",
              updatedAt: sql`now()`,
            },
      )
      .where(eq(extractionJobs.id, input.jobId));
    return requeue ? "requeued" : "failed";
  });
}

// ---------- recovery ----------

/**
 * Recover jobs whose worker vanished: lease expired while `running`. Requeue within the attempt
 * budget (new dispatch_seq, old token revoked) or fail visibly. One atomic statement, safe to run
 * from any number of workers concurrently.
 */
export async function sweepExpiredLeases(db: Executor): Promise<number> {
  const result = await db.execute(sql`
    WITH expired AS (
      SELECT id, attempt_token FROM extraction_jobs
      WHERE status = 'running' AND lease_expires_at < now()
      FOR UPDATE SKIP LOCKED
    ),
    updated AS (
      UPDATE extraction_jobs j SET
        status        = CASE WHEN j.attempt < ${MAX_ATTEMPTS} THEN 'queued'::job_status ELSE 'failed'::job_status END,
        attempt       = CASE WHEN j.attempt < ${MAX_ATTEMPTS} THEN j.attempt + 1 ELSE j.attempt END,
        dispatch_seq  = CASE WHEN j.attempt < ${MAX_ATTEMPTS} THEN j.dispatch_seq + 1 ELSE j.dispatch_seq END,
        last_error    = CASE WHEN j.attempt < ${MAX_ATTEMPTS}
                          THEN 'attempt ' || j.attempt || ' lost its worker (lease expired), retrying'
                          ELSE 'gave up after ' || j.attempt || ' attempts: worker lost (lease expired)' END,
        failure_kind  = 'retryable',
        attempt_token = NULL,
        lease_expires_at = NULL,
        worker_id     = NULL,
        updated_at    = now()
      FROM expired e
      WHERE j.id = e.id
      RETURNING e.attempt_token AS token
    )
    UPDATE extraction_attempts SET outcome = 'abandoned', error = 'lease expired', finished_at = now()
    WHERE attempt_token IN (SELECT token FROM updated) AND outcome = 'running'
    RETURNING id
  `);
  return result.length;
}

/**
 * Manual retry of the current version after a failure. Resets the attempt budget, bumps
 * dispatch_seq (so no stale BullMQ entry can block it) and optionally switches model.
 */
export async function retryCurrentVersion(
  db: Executor,
  documentId: string,
  choice: { llmProvider?: string; llmModel?: string } = {},
): Promise<{ ok: true } | { ok: false; error: "NOT_FOUND" | "NOT_FAILED"; status?: string }> {
  return db.transaction(async (tx) => {
    const [doc] = await tx
      .select({ currentVersionId: documents.currentVersionId })
      .from(documents)
      .where(eq(documents.id, documentId))
      .for("update");
    if (!doc?.currentVersionId) return { ok: false, error: "NOT_FOUND" };
    const [job] = await tx
      .select({ id: extractionJobs.id, status: extractionJobs.status })
      .from(extractionJobs)
      .where(eq(extractionJobs.documentVersionId, doc.currentVersionId))
      .for("update");
    if (!job) return { ok: false, error: "NOT_FOUND" };
    if (job.status !== "failed") return { ok: false, error: "NOT_FAILED", status: job.status };
    await tx
      .update(extractionJobs)
      .set({
        status: "queued",
        attempt: 1,
        dispatchSeq: sql`${extractionJobs.dispatchSeq} + 1`,
        lastError: null,
        failureKind: null,
        ...(choice.llmProvider ? { llmProvider: choice.llmProvider } : {}),
        ...(choice.llmModel ? { llmModel: choice.llmModel } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(extractionJobs.id, job.id));
    return { ok: true };
  });
}
