import { Queue, Worker, type Job } from "bullmq";
import { Redis } from "ioredis";

export const EXTRACTION_QUEUE = "extraction";

/** The only thing Redis carries: "job X, dispatch N is ready". All state lives in Postgres. */
export interface ExtractionJobPayload {
  jobId: string;
  dispatchSeq: number;
}

/** BullMQ dedupes on this id while the entry exists; dispatch_seq makes every requeue unique. */
// BullMQ forbids ":" in custom ids.
export const bullJobId = (p: ExtractionJobPayload) => `${p.jobId}-${p.dispatchSeq}`;

export function createRedis(url: string): Redis {
  // BullMQ requires maxRetriesPerRequest: null for blocking connections.
  return new Redis(url, { maxRetriesPerRequest: null, enableReadyCheck: true });
}

export function createExtractionQueue(connection: Redis) {
  return new Queue<ExtractionJobPayload>(EXTRACTION_QUEUE, {
    connection,
    defaultJobOptions: {
      // Postgres owns retries; BullMQ only delivers.
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: true,
    },
  });
}

export async function enqueueExtraction(
  queue: Queue<ExtractionJobPayload>,
  payload: ExtractionJobPayload,
): Promise<void> {
  await queue.add("extract", payload, { jobId: bullJobId(payload) });
}

export function createExtractionWorker(
  connection: Redis,
  handler: (payload: ExtractionJobPayload) => Promise<void>,
  options: { concurrency?: number } = {},
) {
  return new Worker<ExtractionJobPayload>(
    EXTRACTION_QUEUE,
    async (job: Job<ExtractionJobPayload>) => handler(job.data),
    {
      connection,
      concurrency: options.concurrency ?? 2,
      // A stalled BullMQ job is simply redelivered; the Postgres claim makes that a no-op
      // unless the job is genuinely queued again. Keep BullMQ's own retry machinery out of it.
      maxStalledCount: 1,
    },
  );
}

export type { Queue, Worker };
