# Spec: Document Extraction & Review — V1

Status: **approved 2026-11-26**, with amendments: model selection across Anthropic and OpenRouter (see *LLM providers & model catalog*), and a review/carry-over rule for gaps.
Deadline: 2026-11-28 23:59 UTC
Brief: [docs/take-home-assignment/README.md](docs/take-home-assignment/README.md)

## Objective

A reviewer uploads a PDF (invoice, lease or market report). An LLM extracts the expected fields for that document type. Each value carries a quote, and the quote must appear verbatim in the parsed text of that version. A value without such a quote is stored as a gap with a reason. In the web UI the reviewer sees each value beside its quote and approves or corrects it. When a revised version arrives, reviews whose evidence didn't change carry over. Only changed values go back to pending, and each one shows its previous value and review.

**Users:** a single reviewer role. There is no auth.

**Success means:** the graders can run `docker compose up`, click through the seeded documents, upload `invoice-001.v2.pdf`, and see exactly `due_date` and `total_amount` waiting for review. They can then kill containers and run `FLUSHALL` mid-extraction without losing anything or leaving a document stuck.

## Tech Stack

| Concern | Choice |
|---|---|
| Runtime | Node 26, TypeScript 5 (strict), ESM |
| Monorepo | pnpm 10 workspaces + Turborepo |
| API | Fastify 5, `@fastify/multipart`, Zod via `fastify-type-provider-zod` |
| DB | Postgres 17, Drizzle ORM + drizzle-kit migrations |
| Queue | Redis 7, BullMQ |
| PDF text | `unpdf` (pdfjs), wrapped behind `parsePdf()`. Chosen over `pdf-parse`, which breaks because of a pdfjs version clash |
| LLM | Two providers. **Anthropic:** `@anthropic-ai/sdk`, structured outputs (`output_config.format` JSON Schema), effort `low`, server-side refusal `fallbacks: "default"` on models that support it. There is no forced `tool_choice` and no `temperature`, because current models reject both. **OpenRouter:** OpenAI-compatible REST at `https://openrouter.ai/api/v1`, `response_format: json_schema` (strict) with `provider.require_parameters: true`. Defaults: `anthropic/claude-sonnet-5-5` with a key, otherwise `fixture` |
| Model catalog | [models.dev](https://models.dev) `api.json` (MIT), fetched and cached by the API. Logos from `https://models.dev/logos/{id}.svg` |
| Web | Vite + React 19, TanStack Query (polling), react-router, Tailwind v4, **shadcn/ui** initialised with preset `b1YmpVjjk` (base-nova style on Base UI primitives, Geist font, lucide icons). The model picker is shadcn Popover + Command (cmdk) |
| Tests | Vitest; Testcontainers (Postgres + Redis) for integration tests |
| Lint/format | ESLint (flat config, typescript-eslint), Prettier |

## Commands

```sh
pnpm install
pnpm build            # turbo run build
pnpm test             # turbo run test        (unit + integration; Docker required for integration)
pnpm lint             # turbo run lint
pnpm typecheck        # turbo run typecheck
pnpm dev              # turbo run dev         (api + worker + web against local compose infra)
docker compose up     # full stack: postgres, redis, migrate, seed, api, worker, web
docker compose up -d postgres redis   # infra only, for pnpm dev
```

`turbo.json` pipeline: `build` depends on `^build`. `test`, `lint` and `typecheck` depend on `^build`. `dev` is persistent and uncached. Dockerfiles use `turbo prune <app> --docker`.

## Project Structure

```
apps/
  api/          Fastify HTTP API: routes, request validation, maps domain errors → HTTP
  worker/       BullMQ consumer, dispatcher (outbox → BullMQ), lease sweeper, heartbeat
  web/          Vite React review UI
packages/
  database/     Drizzle schema, migrations, seed script, repositories, transactional job ops
  extraction/   PURE: pdf text parse, normalization, LLM provider interface + Anthropic + fixture
                provider, prompt building, response validation, evidence + derivation checks,
                carry-over decision function. No Fastify/BullMQ/Drizzle imports.
  queue/        BullMQ connection, queue name, payload type, jobId builder
  shared/       Zod schemas + TS types for API contracts, status enums, field definitions
                (loaded from fixtures/expected-fields.json shape)
docs/take-home-assignment/   Brief + fixtures (read-only)
SPEC.md         This file
README.md       Engineer-facing README (brief §7)
```

Dependency direction (no cycles): `shared` ← `extraction` ← `database` ← `queue` ← `api`/`worker`. `web` depends only on `shared`. Tests live next to the code as `*.test.ts`. Integration tests are named `*.int.test.ts` and live in `apps/worker` and `apps/api`.

## Domain Model

### Tables

**documents**: `id text pk` (fixture ids such as `doc-invoice-001`, otherwise a uuid), `type` (`invoice|lease|market_report`), `title`, `current_version_id fk null`, `created_at`.

**document_versions**: `id uuid pk`, `document_id fk`, `version int`, `pdf bytea`, `pdf_sha256`, `parsed_text text null`, `normalized_text text null`, `created_at`. Unique `(document_id, version)`. Versions are never deleted.

**extraction_jobs** (1:1 with version; this is the outbox): `id uuid pk`, `document_version_id fk unique`, `status` (`queued|running|succeeded|failed`), `attempt int` (budget counter, max 3), `dispatch_seq int` (strictly increasing and never reset), `attempt_token uuid null`, `worker_id null`, `heartbeat_at null`, `lease_expires_at null`, `last_error text null`, `failure_kind` (`retryable|terminal`) null, `updated_at`. Partial index on `(status, lease_expires_at)`.

API status mapping: `queued→queued`, `running→extracting`, `succeeded→extracted`, `failed→failed`.

The job also carries `llm_provider` (`anthropic|openrouter|fixture`) and `llm_model`, chosen at upload or retry.

**extraction_attempts**: one row per claim. `id`, `job_id fk`, `dispatch_seq`, `attempt_token`, `llm_provider`, `llm_model`, `prompt jsonb`, `raw_response jsonb null`, `outcome` (`succeeded|failed|abandoned`), `error null`, `started_at`, `finished_at null`.

**extracted_values**: `id uuid pk`, `document_version_id fk`, `extraction_attempt_id fk`, `field_key`, `field_type`, `value_raw text null`, `value_normalized text null` (canonical string: ISO date, decimal string, etc.), `evidence text null`, `gap_reason null` (see below), `gap_detail text null` (a readable explanation, including the model's reason), `warnings jsonb default []`, `previous_value_id fk null` (the same field's value in the prior version), `created_at`. **Unique `(document_version_id, field_key)`.**

Gap reasons: `NOT_FOUND`, `EVIDENCE_NOT_IN_TEXT`, `EMPTY_EVIDENCE`, `TYPE_INVALID`, `VALUE_EVIDENCE_MISMATCH`, `MISSING_FROM_RESPONSE`.

Warnings: `AMBIGUOUS_EVIDENCE` (the quote matches more than once), `DISAGREES_WITH_PREVIOUS_REVIEW`.

**reviews** (append-only; the latest row per value is the current review): `id uuid pk`, `value_id fk`, `kind` (`approved|corrected`), `corrected_value text null`, `note text null`, `origin` (`human|carried_over`), `carried_from_review_id fk null`, `created_at`.

### Review model

A correction is an **annotation beside the value**. The extracted value is never modified. The effective value is the corrected value if one exists, otherwise the extracted value. The API and UI always show both.

Each value has one derived state: `pending` (no review), `approved`, `corrected`, or `carried_over` (the latest review has `origin='carried_over'`). Progress reports counts of these four states plus `gaps`.

**Gaps are reviewable.** Approving a gap means "confirmed absent". Correcting a gap fills in the value, which is stored as `corrected_value`; `value_*` stays null. An unreviewed gap counts as pending, so every value, gaps included, can reach a reviewed state and progress can reach 100%.

## Behaviour

### Upload (`POST /documents`, `POST /documents/:id/versions`)

1. Validate the multipart request: `type` must be a known type (on create), the file must be ≤10 MB, and the bytes must start with `%PDF-`. `provider` and `model` are optional and default to the env values. If given, they must appear in the model catalog, and the provider must have a configured key. Otherwise respond 400 `MODEL_UNAVAILABLE`.
2. Run one transaction: insert the document (on create), lock the document row `FOR UPDATE`, and reject if the current version's job is `queued` or `running`. Then insert a version with the next version number and an extraction job (`queued`, attempt 1, dispatch_seq 1), and set `current_version_id`.
3. Respond **202** with the document. The API never calls Redis or the LLM. A rejected upload returns **409** with `{ error: "VERSION_IN_PROGRESS", currentVersion, status }`.

### Dispatch

The dispatcher runs in the worker at startup and every 2 s. It selects `status='queued'` jobs and calls `queue.add` with `jobId = "<jobId>:<dispatch_seq>"`, `attempts: 1`, `removeOnComplete: true`, and `removeOnFail: true`. A duplicate add with the same id is a no-op. After `FLUSHALL` the ids are gone, so re-adding works. Because `dispatch_seq` increases on every requeue, a stale BullMQ entry can never block a retry.

### Claim, lease, heartbeat

When the worker receives a BullMQ job, it runs `UPDATE … SET status='running', attempt_token=gen_random_uuid(), lease_expires_at=now()+30s … WHERE id=$1 AND status='queued' AND dispatch_seq=$2 RETURNING`. Zero rows means the job is a no-op ack. Lease times always use Postgres `now()`.

A heartbeat runs every 5 s (`LEASE_MS`/`HEARTBEAT_MS` configurable): `UPDATE … SET lease_expires_at=now()+30s WHERE id=$1 AND attempt_token=$2`. If it updates zero rows, the worker aborts the LLM call (`AbortController`) and records the attempt as `abandoned`.

### Extraction attempt

1. Parse the PDF and store `parsed_text` and `normalized_text` on the version (overwriting is idempotent). If parsing fails or the text is empty, the job fails with a terminal error and is not retried automatically.
2. Build the prompt from the field definitions and normalized text, call the LLM, and store the prompt and raw response on `extraction_attempts`.
3. Validate the response (below). This always produces exactly one record per expected field.
4. Commit everything in **one transaction**, guarded by `WHERE attempt_token=$token AND lease_expires_at > now()` with a row lock on the job. The transaction inserts the values (`ON CONFLICT (document_version_id, field_key) DO NOTHING`), applies carry-over, and sets the job to `succeeded`. If the guard fails, nothing is written and the attempt is `abandoned`.
5. On an LLM or network error or an invalid response shape, set `attempt < 3` → `queued`, `attempt+1`, `dispatch_seq+1`. Otherwise set `failed` with `last_error`.

### Sweeper (worker, every 2 s and at startup)

Find jobs with `status='running' AND lease_expires_at < now()`, mark their open attempt `abandoned`, clear the token, and apply the same retry/fail transition as step 5. This is a single atomic `UPDATE`, so it is safe with multiple workers.

### Manual retry (`POST /documents/:id/retry`)

Allowed only when the current version's job is `failed`. It sets `queued`, `attempt=1` and `dispatch_seq+1`, and clears the error. The optional body `{ provider?, model? }` switches the model, with the same validation as upload. Anything else returns 409.

### LLM providers & model catalog

- **Provider interface** (`packages/extraction`): `extract({ model, prompt, schema, signal }) → { raw, parsed | error }`. There are three implementations: `anthropic`, `openrouter`, and `fixture`. Each returns its raw response so the attempt row can store it, including when the response is invalid. API keys exist only in the worker and API env (`ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`) and never reach the browser.
- **`GET /models`**: the API fetches `https://models.dev/api.json`, keeps only `anthropic` and `openrouter`, and caches the trimmed result in memory for 6 h. This cache is not durable and doesn't need to be. If the fetch fails, it serves a small trimmed snapshot committed in the repo (`packages/shared/src/models-snapshot.json`), so the dropdown and validation still work offline.
  - **Filter:** `structured_output || tool_call`, `status !== "deprecated"`, and `modalities.input` includes `text`.
  - **Model fields returned:** `{ provider, id, name, lab, logoUrl, costIn, costOut, context }`.
  - **Provider fields returned:** `{ id, name, configured, logoUrl }`, where `configured` means the key env var is set.
  - `lab` is the prefix of `canonical_model_id`, falling back to the id prefix before `/`, then to the provider id.
  - `logoUrl` is `https://models.dev/logos/{lab}.svg`.
- **The dropdown** appears in the upload dialog, the new-version dialog and the Retry action. It is a searchable combobox grouped by provider, and each provider header shows the provider logo. Each row shows the lab logo, model name and `$in/$out per M`. Providers without a key are shown but disabled, with the hint "set OPENROUTER_API_KEY". The selection defaults to the env defaults. Logos are monochrome `currentColor` SVGs, so they render through CSS `mask-image` with `background-color: currentColor` to follow light and dark themes. A plain `<img>` would always render black.
- The provider and model used are shown on the detail page next to the version, which also helps debugging.

### Evidence validation (pure, `packages/extraction`)

- **Normalization** (applied the same way to the document text and the quote): NBSP becomes a space, then every run of whitespace (including newlines and tabs) collapses to a single space and the result is trimmed. Curly single and double quotes become straight quotes. Explicit ligatures (`ﬁ ﬂ ﬀ ﬃ ﬄ`) are expanded. **Case, digits, punctuation, currency symbols and hyphens are left unchanged.**
- **Existence:** the normalized evidence must be a substring of the version's `normalized_text`, otherwise the field is a gap with `EVIDENCE_NOT_IN_TEXT`. More than one match adds `AMBIGUOUS_EVIDENCE`.
- **Derivation:** the normalized value must be derivable from the evidence.
  - `money`, `percent` and `number`: some numeric token in the evidence parses to the value. Digits are required; the English number words zero–ninety-nine are also accepted.
  - `date`: some date expression in the evidence (`YYYY-MM-DD`, or `Month D, YYYY`) parses to the value.
  - `string`: the value appears in the evidence, compared case-insensitively.
  - Failure gives a gap with `VALUE_EVIDENCE_MISMATCH`.
- A field that is missing from the response, or that has a null value or null evidence, becomes a gap with the LLM's reason, or `MISSING_FROM_RESPONSE`.
- A gap always has `value_* = null`. The rejected candidate value is kept only in the raw response on `extraction_attempts`.

### Carry-over (pure function, applied inside the commit transaction)

For each field of version N, look up version N-1's value for the same field and its current review. Carry the review over when **all** of these hold:

1. a previous review exists;
2. **either** neither value is a gap, the old and new **extracted** `value_normalized` are equal (the corrected value is not used here), and the old `evidence` (normalized) is a substring of version N's `normalized_text`;
3. **or** both values are gaps with the same `gap_reason`. This carries "confirmed absent" or a filled-in correction forward. It is safe because nothing in the evidence changed in a way extraction could detect.

Conditions (3) and (4) referred to below are the value-equality and evidence-substring parts of clause 2.

When all hold, insert a review row with `origin='carried_over'` and `carried_from_review_id`. Otherwise the value stays pending with `previous_value_id` set. If (4) holds but (3) fails, add the warning `DISAGREES_WITH_PREVIOUS_REVIEW`.

Known limitation (to be documented): if the old quote survives in a historical passage of the new version while the field's meaning has changed and its value happens to be the same, the review is wrongly carried over.

### Read endpoints

- `GET /documents`: list with type, title, current version number, status, and progress counts.
- `GET /documents/:id`: the current version, its status, `last_error`, and its values (each with the effective value, current review, warnings, gap reason, and `previous` = previous value plus its review), plus `normalized_text` for highlighting.
- `GET /documents/:id/versions/:version`: the same shape for any historical version.
- `GET /documents/:id/progress`: `{ pending, approved, corrected, carriedOver, gaps }` for the current version.
- `POST /values/:id/review`: `{ action: "approve" }` or `{ action: "correct", value: string, note?: string }`. This appends a review row and returns the value.

### UI

- **List page:** the version number with a status badge only when it needs attention (queued, extracting, failed), and a progress bar with an "N need review" count. It polls every 2 s while any document is `queued` or `extracting`, and stops otherwise.
- **Detail page:** values that need attention come first: pending, then gaps, then reviewed. Each row shows the field, effective value, quote, state badge and warnings. Approve and correct actions are inline; correcting takes a value and an optional note. Values that differ from the previous version (compared on *extracted* values, like carry-over) get a "Changed" tag and show what the previous version had and how it was reviewed. Rows keep their order while the page is open, so a review never moves the list under the cursor. Keyboard review: `j`/`k` move, `a` approves, `c` corrects, `Esc` cancels; after a review the selection advances to the next pending value. The document text is shown with the selected quote highlighted (all matches if ambiguous). Failed documents show `last_error` and a Retry button. The upload-new-version control is disabled while extraction is in progress, and a 409 shows its reason.
- **Version switcher:** read-only view of historical versions.

### Seeding

A one-shot `seed` compose service runs after `migrate`. It inserts version 1 of each document in `documents.json` through the same upload service function, idempotent by fixture id. `ANTHROPIC_API_KEY` comes from `.env`. With `LLM_PROVIDER=fixture`, a deterministic provider returns canned responses keyed by `pdf_sha256`, so the stack is usable without a key.

## Code Style

```ts
// packages/extraction/src/evidence.ts: pure, total, discriminated results; no throws for expected outcomes
export type EvidenceCheck =
  | { ok: true; matches: number }
  | { ok: false; reason: "EMPTY_EVIDENCE" | "EVIDENCE_NOT_IN_TEXT" };

export function checkEvidence(normalizedText: string, evidence: string | null): EvidenceCheck {
  const quote = normalize(evidence ?? "");
  if (quote.length === 0) return { ok: false, reason: "EMPTY_EVIDENCE" };
  const matches = countOccurrences(normalizedText, quote);
  return matches > 0 ? { ok: true, matches } : { ok: false, reason: "EVIDENCE_NOT_IN_TEXT" };
}
```

- Expected outcomes (gaps, conflicts, failed attempts) are values, not exceptions. Exceptions are for bugs and infrastructure.
- Use `camelCase` in TS and `snake_case` in SQL. Zod schemas in `shared` are the single source for API types.
- No `any`. Named exports only. One function per concern; extraction logic takes no I/O handles.

## Testing Strategy

- **Unit (Vitest, `packages/extraction`):** normalization (the lease line break, NBSP, curly quotes), evidence existence and ambiguity, derivation for each type (`twenty-four (24)`, `March 1, 2025`, `$2,350.00`, `4.2%`), response → one record per field, and the carry-over function over the real v1/v2 invoice text.
- **Integration (Vitest + Testcontainers, real PG + Redis, fixture LLM provider):** the five priority tests:
  1. Worker killed mid-extraction, then `FLUSHALL`, then restart: recovery completes the job without manual action.
  2. A stale worker (expired lease, new token issued) cannot commit; no values or reviews change.
  3. Running an extraction again for an already completed version produces no duplicate values and leaves reviews untouched.
  4. A fabricated quote, an omitted field, and `median_household_income` with a real but unrelated quote (`$2,540`) all end as gaps or are flagged as specified.
  5. Review all v1 invoice values, upload v2: exactly `due_date` and `total_amount` are pending, and the other three are `carried_over`. v1 values and reviews remain queryable.
- **API tests (Fastify `inject`):** 202 on upload, 409 on a version uploaded during extraction, review validation.
- **Manual checks before submission:** real-LLM run on all fixtures, retry exhaustion, `docker compose restart` mid-extraction, `FLUSHALL`.

## Boundaries

- **Always:** keep `packages/extraction` pure; write durable state to Postgres before anything touches Redis; guard every result commit with the attempt token; run `pnpm lint typecheck test` before each commit; use one-line conventional commit messages.
- **Ask first:** changing the schema or carry-over rule after approval; adding a dependency not listed above; changing the 409 superseding policy; anything that makes an upload wait on Redis or the LLM.
- **Never:** commit `.env` or API keys; edit `docs/take-home-assignment/**`; delete or update historical versions, values or reviews; store state that must survive in Redis only; skip or delete a failing test to get green.

## Success Criteria

1. `docker compose up` on a clean machine migrates, seeds 3 documents (v1 only), and serves the UI. All three reach `extracted` (with a key) or `failed` with a visible reason (without one, unless `LLM_PROVIDER=fixture`).
2. `POST /documents` returns 202 in under 200 ms with the LLM stubbed to take 30 s.
3. Killing the worker mid-extraction, with or without `FLUSHALL`, ends with the document `extracted` or `failed`+retryable within 90 s of restart. It never stays in `extracting`.
4. Every value is either a non-gap whose normalized evidence appears in that version's text, or a gap with `value: null` and a reason.
5. `median_household_income` is a gap for `doc-report-001`.
6. After uploading `invoice-001.v2.pdf` with v1 fully reviewed, exactly `due_date` and `total_amount` are pending and the other three are `carried_over`. The pending ones show their v1 value and review.
7. Uploading a version while the current one is `queued` or `extracting` returns 409, and the UI explains why.
8. Redoing work (redelivery, sweeper, manual retry of a succeeded job) never creates duplicate `extracted_values` rows.
9. `pnpm build`, `pnpm test` and `pnpm lint` pass through Turborepo from the repo root.
10. The README covers every item in brief §7.
11. The model dropdown lists Anthropic and OpenRouter models with logos, still works when models.dev can't be reached (snapshot), disables providers without a key, and the chosen provider and model are recorded on the job and each attempt. An extraction succeeds end to end with one Anthropic model and one OpenRouter model.

## Out of Scope (Deferred)

- Second-LLM semantic verifier: adds cost and latency and doesn't guarantee correctness; human review covers it.
- Canonical evidence span resolver: needs a parser per document type; the simple rule passes the fixtures.
- Highlighting at raw-parser offsets: the highlight works on normalized text, which is enough to review.
- Auth, multi-user reviewers, audit identity: one reviewer role.
- SSE or websockets: status changes a few times per document; polling is enough.
- Version queueing or superseding: we reject with 409 to keep inheritance predictable.
- OCR for scanned PDFs, multi-page chunking, PDF storage in object storage (S3/GCS): fixtures are one-page text PDFs. PDFs go to object storage at scale.
- Deployment and IaC: only if time remains after success criteria 1–10.

## Resolved Decisions

1. **Gaps and review:** gaps can be reviewed and their reviews carry over (see Review model and Carry-over).
2. **Models:** Anthropic and OpenRouter, selected through a model dropdown backed by the models.dev catalog with logos. The default is `anthropic` / `claude-sonnet-5-5`.
3. **Integration tests:** Testcontainers. Tests are self-contained, each run gets a clean Postgres and Redis, `FLUSHALL` and container kills can be scripted, and nothing depends on a compose stack already running.
4. **Deploy:** decided at the end, after success criteria 1–10 are met.

## Open Questions

None.
