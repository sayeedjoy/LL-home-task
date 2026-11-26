import { createDb } from "@app/database";
import { resolveDefaultModel } from "@app/shared";
import { buildApp } from "./app.js";
import { ModelCatalogService } from "./catalog.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");

const { db, close } = createDb(databaseUrl);
const defaultModel = resolveDefaultModel(process.env);
const catalog = new ModelCatalogService({
  env: process.env,
  defaults: defaultModel,
  live: process.env.MODELS_DEV_DISABLED !== "1",
});
const app = await buildApp({
  db,
  defaultModel,
  validateModel: catalog.validator(),
  catalog: () => catalog.get(),
  logger: true,
});

const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: "0.0.0.0" });
app.log.info({ defaultModel }, "api ready");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void app.close().then(close).then(() => process.exit(0));
  });
}
