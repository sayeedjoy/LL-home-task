import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { Wait } from "testcontainers";
import { sql } from "drizzle-orm";
import { createDb } from "../client.js";
import { runMigrations } from "../migrate.js";

export interface TestInfra {
  databaseUrl: string;
  redisUrl: string;
  db: ReturnType<typeof createDb>["db"];
  /** Remove all rows, keep schema. Call between tests. */
  reset(): Promise<void>;
  stop(): Promise<void>;
}

/** Start a migrated Postgres (and optionally Redis) for one test file. */
export async function startTestInfra(options: { redis?: boolean } = {}): Promise<TestInfra> {
  const [pg, redis]: [StartedPostgreSqlContainer, StartedRedisContainer | null] = await Promise.all([
    // Exec-free wait strategies: the default internal-port check uses docker exec, which hangs on some
    // Docker runtimes (e.g. WSL-based ones).
    new PostgreSqlContainer("postgres:17-alpine").withWaitStrategy(Wait.forHealthCheck()).start(),
    options.redis ? new RedisContainer("redis:7-alpine")
          .withWaitStrategy(Wait.forLogMessage("Ready to accept connections"))
          .start() : Promise.resolve(null),
  ]);
  const databaseUrl = pg.getConnectionUri();
  await runMigrations(databaseUrl);
  const handle = createDb(databaseUrl);
  return {
    databaseUrl,
    redisUrl: redis?.getConnectionUrl() ?? "",
    db: handle.db,
    async reset() {
      await handle.db.execute(
        sql`TRUNCATE reviews, extracted_values, extraction_attempts, extraction_jobs, document_versions, documents CASCADE`,
      );
    },
    async stop() {
      await handle.close();
      await Promise.all([pg.stop(), redis?.stop()]);
    },
  };
}
