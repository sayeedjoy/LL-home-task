import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDocumentType, resolveDefaultModel } from "@app/shared";
import { createDb, type Db } from "./client.js";
import { createDocument } from "./repos/documents.js";

interface ManifestEntry {
  id: string;
  type: string;
  title: string;
  versions: { version: number; file: string }[];
}

/**
 * Seed version 1 of each fixture document through the same function the upload endpoint uses, so
 * seeded documents are extracted by the worker like any upload. Idempotent by fixture id.
 */
export async function seedFixtures(
  db: Db,
  fixturesDir: string,
  model = resolveDefaultModel(process.env),
): Promise<{ id: string; created: boolean }[]> {
  const manifest = JSON.parse(readFileSync(join(fixturesDir, "documents.json"), "utf8")) as ManifestEntry[];
  const results = [];
  for (const entry of manifest) {
    if (!isDocumentType(entry.type)) throw new Error(`unknown document type ${entry.type}`);
    const v1 = entry.versions.find((v) => v.version === 1);
    if (!v1) continue;
    const { created } = await createDocument(db, {
      id: entry.id,
      type: entry.type,
      title: entry.title,
      pdf: readFileSync(join(fixturesDir, v1.file)),
      llmProvider: model.provider,
      llmModel: model.model,
    });
    results.push({ id: entry.id, created });
  }
  return results;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const dir =
    process.env.FIXTURES_DIR ??
    fileURLToPath(new URL("../../../docs/take-home-assignment/fixtures", import.meta.url));
  const { db, close } = createDb(url, { max: 1 });
  try {
    const model = resolveDefaultModel(process.env);
    const results = await seedFixtures(db, dir, model);
    for (const r of results) console.log(`${r.created ? "seeded" : "exists "} ${r.id} (${model.provider}/${model.model})`);
  } finally {
    await close();
  }
}
