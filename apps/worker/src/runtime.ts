import { createDb, listQueuedJobs, sweepExpiredLeases } from "@app/database";
import {
  createExtractionQueue,
  createExtractionWorker,
  createRedis,
  enqueueExtraction,
} from "@app/queue";
import type { WorkerConfig } from "./config.js";
import { processJob, type ProcessOutcome } from "./process-job.js";
import type { ProviderFactory } from "./providers.js";

export interface WorkerRuntime {
  /** Run one dispatcher pass (outbox → Redis). Exposed for tests. */
  dispatchOnce(): Promise<number>;
  sweepOnce(): Promise<number>;
  stop(): Promise<void>;
}

type Log = (message: string, extra?: Record<string, unknown>) => void;

/** Repeat `fn` every `ms`, never overlapping, starting immediately. */
function loop(name: string, ms: number, fn: () => Promise<unknown>, log: Log) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    try {
      await fn();
    } catch (error) {
      log(`${name} failed`, { error: (error as Error).message });
    }
    if (!stopped) timer = setTimeout(tick, ms);
  };
  void tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export function startWorker(
  config: WorkerConfig,
  providers: ProviderFactory,
  options: { log?: Log; onOutcome?: (outcome: ProcessOutcome) => void } = {},
): WorkerRuntime {
  const log: Log = options.log ?? ((m, e) => console.log(JSON.stringify({ msg: m, worker: config.workerId, ...e })));
  const { db, close: closeDb } = createDb(config.databaseUrl);
  const queueConnection = createRedis(config.redisUrl);
  const workerConnection = createRedis(config.redisUrl);
  queueConnection.on("error", () => {});
  workerConnection.on("error", () => {});
  const queue = createExtractionQueue(queueConnection);

  const worker = createExtractionWorker(
    workerConnection,
    async (payload) => {
      const outcome = await processJob(
        { db, providers, workerId: config.workerId, leaseMs: config.leaseMs, heartbeatMs: config.heartbeatMs, log },
        payload,
      );
      options.onOutcome?.(outcome);
    },
    { concurrency: config.concurrency },
  );
  worker.on("error", (error) => log("bullmq worker error", { error: error.message }));

  // Outbox dispatcher: Postgres says what is queued; Redis is (re)told. Idempotent per dispatch_seq,
  // so it also rebuilds the queue after a Redis flush or restart.
  const dispatchOnce = async () => {
    const queued = await listQueuedJobs(db);
    for (const job of queued) await enqueueExtraction(queue, job);
    return queued.length;
  };
  const sweepOnce = async () => {
    const recovered = await sweepExpiredLeases(db);
    if (recovered > 0) log("recovered expired leases", { recovered });
    return recovered;
  };

  const stopDispatch = loop("dispatcher", config.dispatchIntervalMs, dispatchOnce, log);
  const stopSweep = loop("sweeper", config.sweepIntervalMs, sweepOnce, log);

  return {
    dispatchOnce,
    sweepOnce,
    async stop() {
      stopDispatch();
      stopSweep();
      await worker.close();
      await queue.close();
      queueConnection.disconnect();
      workerConnection.disconnect();
      await closeDb();
    },
  };
}
