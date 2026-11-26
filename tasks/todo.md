# Task List — Document Extraction & Review V1

Spec: [SPEC.md](../SPEC.md) · Plan: [plan.md](plan.md)

**Definition of done (every task):** `pnpm lint && pnpm typecheck && pnpm test` green from the root; no `any`; anything left over is parked in SPEC "Out of Scope"; one-line conventional commit; add a README note if the task made a decision worth explaining.

---

## Phase 1: Foundation

### - [x] T1: Monorepo skeleton with a working turbo pipeline
Set up a pnpm workspace with `apps/{api,worker,web}` and `packages/{shared,extraction,database,queue}`, a base tsconfig (strict, ESM), ESLint flat config, Prettier, and Vitest. `turbo.json` defines `build`, `test`, `lint`, `typecheck` and `dev`, with `^build` dependencies. Each package has a trivial export and one test.
- **Acceptance:**
  - `pnpm build`, `pnpm test`, `pnpm lint` and `pnpm typecheck` succeed from the root.
  - A second `pnpm build` shows turbo cache hits.
  - `extraction` cannot import `database` (ESLint `no-restricted-imports`).
- **Verify:** run all four commands twice; confirm `FULL TURBO` on the second run.
- **Files:** `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `eslint.config.js`, per-package `package.json`/`tsconfig.json`
- **Deps:** none · **Size:** M

### - [x] T2: Docker Compose skeleton
Compose runs `postgres:17`, `redis:7`, a one-shot `migrate`, and `api`, `worker` and `web` services. Use one multi-stage Node Dockerfile using `turbo prune --docker`, plus a web Dockerfile that serves the Vite build. The API has `GET /health`, which checks Postgres. Add healthchecks and `depends_on: condition`.
- **Acceptance:**
  - `docker compose up` from a clean state brings every service up healthy.
  - `curl localhost:3000/health` returns ok, and the web page loads.
  - `docker compose restart worker` works.
- **Verify:** `docker compose down -v && docker compose up --build`, then curl health and open the web page.
- **Files:** `docker-compose.yml`, `docker/node.Dockerfile`, `docker/web.Dockerfile`, `.dockerignore`, `apps/api/src/server.ts`
- **Deps:** T1 · **Size:** M

### - [x] T3: Drizzle schema, migrations, Testcontainers harness
Write every table from SPEC §Domain Model: enums, the unique `(document_version_id, field_key)` constraint, and the partial index on jobs. Generate migrations with drizzle-kit and add a `migrate` script. Add a test helper that starts Postgres and Redis containers once per file and truncates between tests.
- **Acceptance:**
  - Migrations apply to an empty database.
  - The helper provides a migrated database and a Redis URL.
  - A test proves that inserting a duplicate `(version, field_key)` fails.
- **Verify:** `pnpm --filter @app/database test`
- **Files:** `packages/database/src/schema.ts`, `drizzle.config.ts`, `migrations/*`, `src/migrate.ts`, `src/testing/containers.ts`
- **Deps:** T1 · **Size:** M

## Phase 2: Pure extraction logic (test-first)

### - [x] T4: Normalization, evidence existence, value derivation
First capture the chosen parser's actual output for all 4 PDFs into `packages/extraction/test/fixtures/*.txt`. Then implement `normalize`, `checkEvidence` (with match count) and `deriveValue(type, evidence, value)` for string, date, money, number and percent, following SPEC §Evidence validation.
- **Acceptance:**
  - The lease rent quote that the parser splits across a line break matches.
  - A quote with curly quotes matches straight quotes in the text.
  - `$2350` does **not** match `$2,350.00`.
  - `twenty-four (24) months` derives to 24, `March 1, 2025` to 2025-03-01, and `4.2%` to 4.2.
  - The quote `"lease ending on February 28, 2027"` rejects the value 2025-03-01.
  - The quote `"2025-09-14"` has 2 matches in the v2 text.
- **Verify:** `pnpm --filter @app/extraction test`
- **Files:** `src/pdf.ts`, `src/normalize.ts`, `src/evidence.ts`, `src/derive.ts`, `*.test.ts`
- **Deps:** T1 · **Size:** M

### - [x] T5: Field defs, prompt builder, response → records, fixture provider
Add a typed loader for `expected-fields.json` (in `shared`) and a prompt builder that produces the structured-output JSON schema. `toRecords(fields, llmResponse, normalizedText)` returns **exactly one** record per expected field, with gap reasons and warnings. Define the `LlmProvider` interface and a `FixtureProvider` with canned responses keyed by PDF sha256, plus a "fabricate" mode for tests.
- **Acceptance:**
  - An omitted field becomes `MISSING_FROM_RESPONSE`.
  - A fabricated quote becomes `EVIDENCE_NOT_IN_TEXT`.
  - `median_household_income` with the quote `"$2,540"`: the outcome is pinned by a test. (The quote exists and derives, so it stays a pending value with a warning. Record this limitation in the README.)
  - Extra or unknown fields in the response are ignored.
- **Verify:** `pnpm --filter @app/extraction test`
- **Files:** `packages/shared/src/fields.ts`, `packages/extraction/src/{prompt,records,provider,fixture-provider}.ts`, `test/fixtures/responses/*.json`
- **Deps:** T4 · **Size:** M

### - [x] T6: Carry-over decision function
`decideCarryOver(prev: {value, review} | null, next: record, nextNormalizedText)` returns `carry | pending | pending+DISAGREES_WITH_PREVIOUS_REVIEW`, following SPEC §Carry-over (including the both-gaps clause).
- **Acceptance:**
  - Using the real v1 and v2 invoice text and realistic records, only `due_date` and `total_amount` come back pending.
  - The result is the same when v2's quote is shorter or longer than v1's.
  - Both-gap with the same reason → carry. A changed gap reason → pending.
- **Verify:** `pnpm --filter @app/extraction test`
- **Files:** `src/carry-over.ts`, `src/carry-over.test.ts`
- **Deps:** T4 · **Size:** S

### Checkpoint A
- [ ] All turbo tasks are green, and compose comes up.
- [ ] The pure logic passes against the **real parser output**.
- [ ] Review the parser's text capture together. If it looks bad, swap the parser now.

## Phase 3: Job lifecycle (highest risk)

### - [x] T7: Upload API (outbox transaction, 202, 409)
Add `POST /documents` and `POST /documents/:id/versions` with Fastify, `@fastify/multipart` and Zod. One transaction inserts the document, locks it `FOR UPDATE`, checks the current job, inserts the version and job, and sets `current_version_id`. Zod contracts live in `shared`. Repositories live in `database`.
- **Acceptance:**
  - Upload returns 202 with a queued job row, and the code path makes no Redis call.
  - A non-PDF, a file over 10 MB, or an unknown type gets 400.
  - A second version while the job is queued or running gets 409 `VERSION_IN_PROGRESS` with the current version and status.
  - Two concurrent version uploads produce exactly one success and one 409.
- **Verify:** `pnpm --filter @app/api test` (Fastify inject + Testcontainers)
- **Files:** `apps/api/src/routes/documents.ts`, `packages/database/src/repos/{documents,jobs}.ts`, `packages/shared/src/api.ts`, tests
- **Deps:** T3, T5 · **Size:** M

### - [x] T8: Worker happy path (dispatcher, claim, heartbeat, fenced commit)
The `queue` package holds the BullMQ connection and `jobIdFor(job)`. The worker has:
- a dispatcher loop (every 2 s and at startup);
- a consumer that atomically claims the job, records an attempt, parses the PDF, calls the provider (fixture), builds records, and commits in one guarded transaction;
- a heartbeat every 10 s that aborts the work if the token is lost.

Intervals come from env so tests can shorten them.
- **Acceptance:**
  - Upload → `succeeded` with 5 value rows, and the attempt row holds the prompt and raw response.
  - Losing the token mid-run (simulated) → `abandoned`, with no rows written.
- **Verify:** `pnpm --filter @app/worker test`
- **Files:** `packages/queue/src/index.ts`, `apps/worker/src/{dispatcher,consumer,heartbeat,commit}.ts`, tests
- **Deps:** T7 · **Size:** M

### - [x] T9: Sweeper, retry transitions, manual retry, chaos tests
Add the sweeper (every 2 s and at startup), the failure transition (`attempt < 3` → requeue with `dispatch_seq+1`, otherwise `failed`), terminal parse failures, and `POST /documents/:id/retry`. Write the integration tests for priority tests 1–3.
- **Acceptance:**
  - (1) Killing the worker mid-LLM call, then `FLUSHALL`, then starting a new worker → `succeeded` with no manual action.
  - (2) A stale worker's commit is rejected, and there are no duplicate or changed rows.
  - (3) Re-delivering a succeeded job is a no-op.
  - A provider that always fails ends `failed` after 3 attempts with `last_error`. Retry → queued → succeeds after the provider is fixed.
  - A retry after a failure isn't blocked by a stale BullMQ id.
- **Verify:** `pnpm --filter @app/worker test`
- **Files:** `apps/worker/src/{sweeper,transitions}.ts`, `apps/api/src/routes/retry.ts`, `apps/worker/test/chaos.int.test.ts`
- **Deps:** T8 · **Size:** M

### Checkpoint B
- [ ] Chaos tests 1–3 are green and stay green over 3 consecutive runs (no flakes).
- [ ] Manual check: `docker compose up`, upload, `docker compose kill worker` mid-run, `redis-cli FLUSHALL`, `docker compose up -d worker` → the document completes.

## Phase 4: Review backend

### - [x] T10: Read endpoints, review endpoint, progress
Add `GET /documents`, `GET /documents/:id`, `GET /documents/:id/versions/:version`, `GET /documents/:id/progress` and `POST /values/:id/review`, with shapes as in SPEC §Read endpoints. State and progress are derived from the latest review. Reviews are append-only.
- **Acceptance:**
  - approve, correct (with a value and an optional note) and correcting a gap all work, and the state changes accordingly.
  - Progress counts are correct.
  - An earlier version stays readable with its own text and reviews after a newer version exists.
  - A correct action without a value gets 400.
- **Verify:** `pnpm --filter @app/api test`
- **Files:** `apps/api/src/routes/{documents-read,values}.ts`, `packages/database/src/repos/{values,reviews}.ts`, `packages/shared/src/api.ts`
- **Deps:** T9 · **Size:** M

### - [x] T11: Carry-over in the commit + revised invoice integration test
Inside the T8 commit transaction, load the previous version's values and current reviews, run `decideCarryOver`, insert carried-over reviews, and set `previous_value_id` and warnings.
- **Acceptance (priority test 5):**
  - Seed v1, review all five values (including one correction), upload v2 → exactly `due_date` and `total_amount` are pending with `previous` populated, and the other three are `carried_over`.
  - v1's values and reviews are unchanged and still queryable.
- **Verify:** `pnpm --filter @app/worker test`
- **Files:** `apps/worker/src/commit.ts`, `packages/database/src/repos/reviews.ts`, `apps/worker/test/carry-over.int.test.ts`
- **Deps:** T6, T10 · **Size:** S

### - [x] T12: Seed service + full `docker compose up`
Add a `seed` script that reads `documents.json`, uploads v1 of each document through the same upload service function, and is idempotent by fixture id. Add the compose `seed` service after `migrate`, with `LLM_PROVIDER` defaulting to `fixture` when no key is set.
- **Acceptance:**
  - `docker compose down -v && docker compose up` → 3 documents, all `extracted`, with no key configured.
  - Running seed twice creates no duplicates.
- **Verify:** the clean compose run above, then `curl localhost:3000/documents`
- **Files:** `packages/database/src/seed.ts`, `docker-compose.yml`
- **Deps:** T11 · **Size:** S

### - [~] T13: Anthropic provider + real-LLM run — provider built and unit-tested; real-key run NOT done (no key on this machine)
Implement `AnthropicProvider` with forced tool use, a JSON schema, `temperature 0`, and `AbortSignal` support. Store the raw response, including when it's invalid. Run all 4 PDFs against a real model and save the responses as the fixture provider's canned data.
- **Acceptance:**
  - All 3 seeded documents extract with a real key.
  - `median_household_income` is a gap.
  - v2's real run gives the expected 2 pending values.
  - An invalid key → `failed` with a readable `last_error`.
- **Verify:** `LLM_PROVIDER=anthropic docker compose up` plus the manual v2 upload. Record the gap rate and cost in the README.
- **Files:** `packages/extraction/src/providers/anthropic.ts`, `test/fixtures/responses/*.json`
- **Deps:** T12 · **Size:** S

### Checkpoint C
- [ ] The backend fully meets success criteria 1–8.
- [ ] A real Claude run is done, and the fixture responses are refreshed from it.

## Phase 5: Review UI

### - [x] T14: Web shell, document list with polling, upload dialog
Use Vite, React 19, Tailwind, shadcn, TanStack Query and react-router. The API client is typed from the `shared` schemas. The list page shows type, title, version, a status badge and a progress bar with "N need review". `refetchInterval` is 2 s only while any document is non-terminal. The upload dialog takes a type and a file.
- **Acceptance:**
  - Uploading shows `queued` → `extracting` → `extracted` with no manual refresh.
  - Polling stops once everything is terminal (visible in the network tab).
- **Verify:** `pnpm --filter @app/web build` + a manual browser check
- **Files:** `apps/web/src/{main,api,routes/list,components/upload-dialog}.tsx`
- **Deps:** T10 · **Size:** M

### - [x] T15: Detail page (values beside quotes, approve/correct, gaps, highlight)
Rows are ordered pending → gaps → reviewed. Each row shows the field, the effective value (the extracted value under it if corrected), the quote, a state badge and warnings. Approve and correct actions are inline; correct opens a value and note form. Gaps show their reason in a visible style. The document text pane highlights the selected quote, or every occurrence if ambiguous.
- **Acceptance:**
  - Within 5 seconds of opening a document, it's clear how many values need attention and which ones.
  - A gap can be confirmed or filled in.
- **Verify:** a manual walkthrough on all 3 seeded documents
- **Files:** `apps/web/src/routes/detail.tsx`, `components/{value-row,review-form,doc-text}.tsx`
- **Deps:** T14 · **Size:** M

### - [x] T16: New version, retry, previous-value display, version switcher
The new-version upload is disabled while a version is in progress, and a 409 shows its reason. Failed documents show `last_error` and a Retry button. Changed values show "was X · approved/corrected". Carried-over values have their own badge. A read-only version switcher shows older versions.
- **Acceptance:**
  - The full v1 → review → v2 flow works in the browser, ending with exactly 2 values to review.
  - Uploading during extraction shows the 409 message.
  - v1 is still viewable.
- **Verify:** a manual walkthrough
- **Files:** `apps/web/src/components/{version-upload,version-switcher,previous-value}.tsx`, `routes/detail.tsx`
- **Deps:** T15 · **Size:** M

### Checkpoint D
- [ ] Success criteria 1–8 can all be shown from the browser.
- [ ] **Cut-line check:** if it's past Fri 14:00 UTC, skip Phase 6 and go to T20.

## Phase 6: Model selection (droppable)

### - [x] T17: `GET /models` catalog + validation
Fetch `https://models.dev/api.json`, trim it to anthropic and openrouter, filter it (structured output or tool call, not deprecated, text input), and map each model to `{provider, id, name, lab, logoUrl, costIn, costOut, context}`. Cache in memory for 6 h and fall back to the committed `models-snapshot.json`. Report `configured` per provider. Accept optional `provider` and `model` on upload and retry, returning 400 `MODEL_UNAVAILABLE` if invalid. The job and attempt record the provider and model.
- **Acceptance:**
  - With the network blocked, the snapshot is served.
  - An unknown model or a provider without a key gets 400.
  - The chosen model is shown on `GET /documents/:id`.
- **Verify:** `pnpm --filter @app/api test` (mocked fetch)
- **Files:** `apps/api/src/models-catalog.ts`, `apps/api/src/routes/models.ts`, `packages/shared/src/models-snapshot.json`, `scripts/snapshot-models.ts`
- **Deps:** T13 · **Size:** M

### - [x] T18: OpenRouter provider
OpenAI-compatible `POST /chat/completions` with `response_format: json_schema` (strict), `provider.require_parameters: true`, `temperature 0` and an AbortSignal. Store the raw response. The worker picks the provider per job.
- **Acceptance:**
  - One OpenRouter model (e.g. `anthropic/claude-sonnet-5.5`) extracts all fixtures successfully.
  - A non-JSON response → a retryable failure with the raw response stored.
- **Verify:** a manual run with `OPENROUTER_API_KEY` + a unit test with a mocked fetch
- **Files:** `packages/extraction/src/providers/openrouter.ts`, `apps/worker/src/providers.ts`
- **Deps:** T17 · **Size:** S

### - [x] T19: Model dropdown with logos
A shadcn Command combobox, grouped by provider, with search. Rows show the lab logo (a CSS `mask-image` with `currentColor`), the name and `$in/$out per M`. Providers without a key are disabled with a hint. It's used in the upload, new-version and retry dialogs.
- **Acceptance:**
  - Logos render correctly in light and dark themes.
  - The selection reaches the job.
  - It still works offline from the snapshot.
- **Verify:** a manual browser check in both themes
- **Files:** `apps/web/src/components/{model-picker,provider-logo}.tsx`, the 3 dialogs
- **Deps:** T17, T16 · **Size:** M

## Phase 7: Ship

### - [x] T20: README + `.env.example`
Cover every item in brief §7: how to run it and what to click first; the monorepo layout and why; the schema and why; the Redis/Postgres split and consistency on failure; the open decisions (correction-as-annotation, 409 superseding, polling, the carry-over rule and its known limitation, the median-income limitation); what was cut; what changes at 10k documents.
- **Acceptance:** someone new can follow it from a clean clone, and every brief §7 bullet has a section.
- **Verify:** read it top to bottom while following the steps
- **Files:** `README.md`, `.env.example`
- **Deps:** T16 (T19 if done) · **Size:** S

### - [~] T21: Final verification + submission checklist — clean rebuild + crash drill done; push, gist, video, deploy are yours
- **Acceptance:**
  - On a fresh clone: `docker compose up` → seeded and extracted.
  - Run the manual chaos script: `docker compose restart` mid-run, `FLUSHALL`, a 409 upload, the v2 flow.
  - `pnpm build test lint` green.
  - Export the session logs to a public gist; push the repo; check every link in incognito.
  - Make the deploy decision.
- **Verify:** the checklist itself
- **Files:** none (fixes only)
- **Deps:** T20 · **Size:** S

### Checkpoint E
- [ ] Success criteria 1–10 are met (11 if Phase 6 was done).
- [ ] Submitted at submit.lomilabs.ai before 2026-11-28 23:59 UTC.

## Phase 8: Review UX revamp (workflow-first)

Scope agreed 2026-11-26: keep the "proofreader's desk" identity (tokens, serif page, highlighter). Change how reviewing *works*, not how the brand looks. Non-goals: new palette or typography, new dependencies, API changes.

### - [x] T22: Stable order + next-pending navigation (pure, tested)
Rows no longer re-sort under the cursor after a review: the attention order is frozen per version, and new ids append. `nextPending(order, values, fromId)` picks the next pending value after the current one, wrapping.
- **Acceptance:** approving the top row leaves every row in place; next-pending skips reviewed rows and wraps; returns null when nothing is pending.
- **Verify:** `apps/web/src/lib/review-nav.test.ts`
- **Files:** `apps/web/src/lib/review-nav.ts`

### - [x] T23: Keyboard review + auto-advance
`j`/`k` (and `↓`/`↑`) move the selection, `a` approves, `c` corrects, `Esc` cancels a correction. Shortcuts are ignored while typing, with modifiers, or with a dialog open. After a successful approve/correct, the selection advances to the next pending value and scrolls into view. A hint row in the values panel teaches the keys. The approve mutation lives on the page so the keyboard and the button share one code path.
- **Acceptance:** a full invoice can be reviewed without the mouse; the document pane follows the selection; read-only versions ignore `a`/`c`.
- **Verify:** CDP-driven browser run (key events, DOM state) + `review-nav` unit tests

### - [x] T24: Show what changed since the previous version
`describeChange(value)` classifies `previous` as changed / unchanged / now-missing / now-found / still-missing by comparing *extracted* values (same basis as carry-over). Changed values get a "Changed" tag next to the field name and a `was → now` line; unchanged ones keep a quiet one-liner.
- **Acceptance:** on invoice v2, `due_date` and `total_amount` read as changed with both values visible; the other three read as unchanged.
- **Verify:** `format.test.ts` + browser screenshot

### - [x] T25: Quieter status, cleaner list and metadata
"Extracted" is the normal state, so it's not badged. Only queued/extracting/failed get a badge. The list merges Version + Status into one column; the detail metadata becomes one text line with the version switcher.
- **Acceptance:** an all-extracted list shows no status badges; a failed or extracting doc still stands out.
- **Verify:** browser screenshots

### - [x] T26: Mobile overflow — no change needed: measured 0 px overflow at 375 px with device emulation; the clipped first screenshots were headless Chrome's minimum window width
The detail page and the list must not overflow at 375 px.
- **Acceptance:** `document.documentElement.scrollWidth <= innerWidth` at 375 px on the list and the detail page.
- **Verify:** CDP device emulation measurement before and after

### - [x] T27: Detail header revamp + document-type icons
One icon per document type (invoice: receipt, lease: key, market report: rising bar chart) as a tile beside the title and in each list row. The type becomes a small label above the title; the version (layers icon), model (provider logo) and upload time (calendar icon, full timestamp on hover) sit under the title, aligned with it.
- **Acceptance:** header metadata aligns with the title; no overflow at 375 px; both themes legible.
- **Verify:** CDP screenshots (light, dark, 375 px) + keyboard flow rerun
- **Also:** the upload dialog shows the type icons on its type toggle, and the PDF row has a file icon (upload arrow while empty, check once chosen); both upload and new-version dialogs share it.
- **Files:** `apps/web/src/components/{document-type,app-shell}.tsx`, `apps/web/src/routes/{document-detail,documents-list}.tsx`, `apps/web/src/components/upload-dialogs.tsx`
