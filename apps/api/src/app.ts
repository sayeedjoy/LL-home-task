import Fastify, { type FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import { sql } from "drizzle-orm";
import type { Db } from "@app/database";
import type { ApiError } from "@app/shared";
import { documentRoutes } from "./routes/documents.js";
import { valueRoutes } from "./routes/values.js";
import type { ModelValidator } from "./models.js";
import type { ModelCatalog } from "@app/shared";

export const MAX_PDF_BYTES = 10 * 1024 * 1024;

export interface AppDeps {
  db: Db;
  defaultModel: { provider: string; model: string };
  validateModel: ModelValidator;
  /** Model catalog for the UI dropdown (GET /models). */
  catalog?: () => Promise<ModelCatalog>;
  logger?: boolean;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 1024 * 1024 });
  await app.register(multipart, { limits: { fileSize: MAX_PDF_BYTES, files: 1, fields: 10 } });

  app.setErrorHandler((error: Error & { statusCode?: number; code?: string }, _req, reply) => {
    const status = error.statusCode && error.statusCode < 500 ? error.statusCode : 500;
    if (status === 500) app.log.error(error);
    const body: ApiError = {
      error: error.code ?? (status === 500 ? "INTERNAL" : "BAD_REQUEST"),
      message: status === 500 ? "internal error" : error.message,
    };
    void reply.status(status).send(body);
  });

  app.get("/health", async () => {
    await deps.db.execute(sql`select 1`);
    return { ok: true };
  });

  app.get("/models", async (_req, reply) => {
    if (!deps.catalog) return reply.status(404).send(apiError("NOT_FOUND", "model catalog not configured"));
    return deps.catalog();
  });

  await app.register(documentRoutes, deps);
  await app.register(valueRoutes, deps);
  return app;
}

export function apiError(error: string, message: string, details?: unknown): ApiError {
  return details === undefined ? { error, message } : { error, message, details };
}
