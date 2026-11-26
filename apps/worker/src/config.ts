import { hostname } from "node:os";

export interface WorkerConfig {
  databaseUrl: string;
  redisUrl: string;
  workerId: string;
  /** Lease length; a worker that stops heartbeating loses the job after this long. */
  leaseMs: number;
  heartbeatMs: number;
  dispatchIntervalMs: number;
  sweepIntervalMs: number;
  concurrency: number;
}

const num = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function loadConfig(env: Record<string, string | undefined> = process.env): WorkerConfig {
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  if (!env.REDIS_URL) throw new Error("REDIS_URL is required");
  return {
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    workerId: env.WORKER_ID ?? `${hostname()}:${process.pid}`,
    leaseMs: num(env.LEASE_MS, 30_000),
    heartbeatMs: num(env.HEARTBEAT_MS, 5_000),
    dispatchIntervalMs: num(env.DISPATCH_INTERVAL_MS, 2_000),
    sweepIntervalMs: num(env.SWEEP_INTERVAL_MS, 2_000),
    concurrency: num(env.WORKER_CONCURRENCY, 2),
  };
}
