import {
  claimJob,
  commitExtraction,
  heartbeat,
  markAttemptAbandoned,
  recordAttemptIo,
  recordFailure,
  saveVersionText,
  type ClaimedJob,
  type Db,
} from "@app/database";
import {
  buildPrompt,
  LlmError,
  normalize,
  parseLlmOutput,
  parsePdf,
  PdfParseError,
  toRecords,
} from "@app/extraction";
import { FIELD_DEFINITIONS } from "@app/shared";
import type { ExtractionJobPayload } from "@app/queue";
import type { ProviderFactory } from "./providers.js";

export interface ProcessDeps {
  db: Db;
  providers: ProviderFactory;
  workerId: string;
  leaseMs: number;
  heartbeatMs: number;
  log?: (message: string, extra?: Record<string, unknown>) => void;
}

export type ProcessOutcome = "not_claimed" | "succeeded" | "requeued" | "failed" | "abandoned";

/**
 * Run one delivery of an extraction job. Every outcome is written to Postgres; nothing is thrown
 * for expected failures. If this process dies mid-way the lease expires and the sweeper recovers.
 */
export async function processJob(deps: ProcessDeps, payload: ExtractionJobPayload): Promise<ProcessOutcome> {
  const log = deps.log ?? (() => {});
  const job = await claimJob(deps.db, { ...payload, workerId: deps.workerId, leaseMs: deps.leaseMs });
  if (!job) return "not_claimed";
  log("claimed", { jobId: job.jobId, attempt: job.attempt, dispatchSeq: job.dispatchSeq });

  const abort = new AbortController();
  let leaseLost = false;
  const beat = setInterval(() => {
    heartbeat(deps.db, { jobId: job.jobId, token: job.token, leaseMs: deps.leaseMs })
      .then((owned) => {
        if (!owned && !leaseLost) {
          leaseLost = true;
          abort.abort();
        }
      })
      .catch(() => {
        // DB blip: keep trying; if it persists the lease expires and the job is recovered.
      });
  }, deps.heartbeatMs);

  try {
    const outcome = await run(deps, job, abort.signal);
    if (leaseLost && outcome !== "succeeded") {
      await markAttemptAbandoned(deps.db, job.token, "lease lost during extraction");
      return "abandoned";
    }
    log(outcome, { jobId: job.jobId });
    return outcome;
  } catch (error) {
    // Unexpected (e.g. database unavailable). Try to record it; otherwise the lease expiry covers it.
    log("unexpected error", { jobId: job.jobId, error: (error as Error).message });
    try {
      return await recordFailure(deps.db, {
        jobId: job.jobId,
        token: job.token,
        error: `unexpected worker error: ${(error as Error).message}`,
        retryable: true,
      }).then((r) => (r === "not_owner" ? "abandoned" : r));
    } catch {
      return "abandoned";
    }
  } finally {
    clearInterval(beat);
  }
}

async function run(deps: ProcessDeps, job: ClaimedJob, signal: AbortSignal): Promise<ProcessOutcome> {
  const fail = async (error: string, retryable: boolean, rawResponse?: unknown) => {
    const r = await recordFailure(deps.db, { jobId: job.jobId, token: job.token, error, retryable, rawResponse });
    return r === "not_owner" ? "abandoned" : r;
  };

  let parsedText: string;
  try {
    parsedText = await parsePdf(job.pdf);
  } catch (error) {
    if (error instanceof PdfParseError) return fail(error.message, false);
    throw error;
  }
  const normalizedText = normalize(parsedText);
  await saveVersionText(deps.db, job.versionId, { parsed: parsedText, normalized: normalizedText });

  const fields = FIELD_DEFINITIONS[job.documentType];
  const prompt = buildPrompt(job.documentType, fields, normalizedText);
  await recordAttemptIo(deps.db, job.token, {
    prompt: { provider: job.llmProvider, model: job.llmModel, system: prompt.system, user: prompt.user, schema: prompt.schema },
  });

  let response;
  try {
    const provider = deps.providers(job.llmProvider);
    response = await provider.complete({ model: job.llmModel, ...prompt, signal });
  } catch (error) {
    if (signal.aborted) return "abandoned";
    if (error instanceof LlmError) return fail(`LLM error: ${error.message}`, error.retryable, error.raw ?? undefined);
    return fail(`LLM error: ${(error as Error).message}`, true);
  }
  await recordAttemptIo(deps.db, job.token, { rawResponse: response.raw });

  const parsed = parseLlmOutput(response.output);
  if (!parsed.ok) return fail(parsed.error, true);

  const records = toRecords(fields, parsed.output, normalizedText);
  const committed = await commitExtraction(deps.db, {
    jobId: job.jobId,
    token: job.token,
    attemptId: job.attemptId,
    versionId: job.versionId,
    documentId: job.documentId,
    normalizedText,
    records,
  });
  if (!committed) {
    await markAttemptAbandoned(deps.db, job.token, "lost ownership before commit (stale worker)");
    return "abandoned";
  }
  return "succeeded";
}
