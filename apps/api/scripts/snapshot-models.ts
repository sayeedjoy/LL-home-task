// Refresh the committed offline fallback for GET /models:
//   pnpm --filter @app/api snapshot:models [path/to/api.json]
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { trimCatalog } from "@app/shared";

const source = process.argv[2];
const raw = source ? JSON.parse(readFileSync(source, "utf8")) : await (await fetch("https://models.dev/api.json")).json();
const trimmed = trimCatalog(raw);
const out = fileURLToPath(new URL("../src/models-snapshot.json", import.meta.url));
writeFileSync(out, JSON.stringify({ capturedAt: new Date().toISOString().slice(0, 10), ...trimmed }) + "\n");
console.log(`wrote ${trimmed.models.length} models to ${out}`);
