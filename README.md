# Extraction Review

PDFs go in, an LLM extracts typed fields, and a human reviews every value against the exact quote it came from. When a revised PDF arrives, reviews whose evidence didn't change carry over, and only the changed values come back for review.

The design decisions are in [SPEC.md](SPEC.md) and the build plan is in [tasks/](tasks/).

## Run it

```sh
cp .env.example .env      # optional: add ANTHROPIC_API_KEY and/or OPENROUTER_API_KEY
docker compose up --build
```

- UI: <http://localhost:8080> · API: <http://localhost:3000>
- Compose starts Postgres and Redis, runs the migrations, and **seeds version 1** of the three sample documents. The API, the worker and the web app then come up.
- **No key? It still works.** Without a key, extraction uses the deterministic `fixture` provider, which has canned responses for the sample PDFs. With `ANTHROPIC_API_KEY` set, the default is `anthropic/claude-sonnet-5-5`. Every upload and retry also lets you pick any Anthropic or OpenRouter model from a dropdown, populated from [models.dev](https://models.dev).

### What to click first

1. Open **Invoice — Meridian Office Supplies**. Each value sits beside its quote, and clicking a value highlights that quote in the document text. Approve four values and **Correct** one.
2. Click **Upload new version** and choose `docs/take-home-assignment/fixtures/documents/invoice-001.v2.pdf`. The page polls while it extracts. Afterwards **2 of 5 values need review** (due date, total), each showing its v1 value and review. The other three are *carried over*, including your correction. Use the version switcher to view v1 read-only.
3. Open the **market report**. `median_household_income` is a **gap**: the report never states it, so there is no value. You can confirm it as absent or fill it in.

### Break it on purpose

```sh
FIXTURE_DELAY_MS=30000 docker compose up -d worker     # make "the LLM" slow
# upload a version in the UI, then while it shows "Extracting":
docker compose kill worker
docker compose exec redis redis-cli FLUSHALL
FIXTURE_DELAY_MS=0 docker compose up -d worker
# ~30s later (lease expiry) the document completes; attempt 1 is recorded as "abandoned".
```

Uploading a new version while one is still extracting returns **409** with the reason, and the UI shows it.

### Develop

```sh
pnpm install
docker compose up -d postgres redis
pnpm build && pnpm test && pnpm lint   # all via turbo; integration tests start their own containers
pnpm dev                               # api :3000, worker, web :5173 (proxies /api)
```

Integration tests use Testcontainers, so each test file gets its own Postgres and Redis and you only need Docker running.

## Monorepo layout

```
apps/api           Fastify HTTP API: validation, upload, review, model catalog
apps/worker        BullMQ consumer, outbox dispatcher, lease sweeper, heartbeat
apps/web           Vite + React review UI (shadcn/ui on Base UI, Tailwind v4; components in src/components/ui)
packages/shared    API contracts (types + Zod), field definitions, status enums, catalog trimming. No internal deps.
packages/extraction  PURE: PDF→text, normalization, evidence + derivation checks, prompt, LLM providers, carry-over rule
packages/database  Drizzle schema + migrations, the job state machine, read models, seed
packages/queue     BullMQ wiring and the job-id rule
```

Dependencies point one way: `shared ← extraction ← database ← queue ← api/worker`, and `web` depends only on `shared`. An ESLint rule fails the build if `extraction` imports a database, queue or HTTP module. The hard logic (is this quote verbatim? does it support this value? should this review carry over?) lives in `extraction` as pure functions, unit-tested against the real parser output of the fixture PDFs. Turbo's `build → test/lint/typecheck` pipeline is cached. Each Dockerfile uses `turbo prune` so the image only contains its app and the packages it depends on.

## Schema

```
documents ─1:N─ document_versions ─1:1─ extraction_jobs ─1:N─ extraction_attempts
                     │                                              │
                     └─1:N─ extracted_values ──(extraction_attempt_id)┘
                                 │  └─ previous_value_id → same field in the prior version
                                 └─1:N─ reviews (append-only; latest = current)
                                          └─ carried_from_review_id → the review it was copied from
```

- **Versions are immutable and never deleted.** Each version stores its PDF bytes, the raw parsed text and the normalized text. Validation and the UI for version N always use version N's own text, even after N+1 exists.
- **One job row per version.** It is both the outbox entry and the durable job state: status, attempt budget, `dispatch_seq`, lease and fencing token. `extraction_attempts` has one row per claim, holding the prompt, the raw LLM response, the outcome and the error, so every attempt can be debugged, failed ones included.
- **`extracted_values` is unique on `(document_version_id, field_key)`**, so running the same extraction twice cannot duplicate values. A CHECK constraint enforces the hallucination rule in the database itself: a value must have evidence, and a gap cannot hold a value.
- **A correction is an annotation, not a replacement.** The extracted value is never modified. Reviews are appended, and the latest review per value defines its state (`pending`, `approved`, `corrected` or `carried_over`). The API and UI show the effective value plus the extracted one.

## How extraction is coordinated

**Postgres decides what work exists. Redis only wakes workers up.**

1. **Upload.** One transaction writes the document, the version (with the PDF) and a `queued` job row, then the API returns **202**. The API never talks to Redis or the LLM, so uploads are instant and can't be lost between two systems (transactional outbox).
2. **Dispatch.** Every 2 s, and at startup, the worker copies `queued` rows into BullMQ with `jobId = <job>-<dispatch_seq>`. A duplicate add is a no-op. After a `FLUSHALL` the dispatcher simply rebuilds the queue.
3. **Claim.** A single `UPDATE … WHERE status='queued' AND dispatch_seq=$n` moves the job to `running`, issues a fresh `attempt_token`, and sets a 30 s lease timed by Postgres's clock. Redelivered or stale messages match zero rows and do nothing.
4. **Heartbeat.** Every 5 s the worker extends the lease, but only if it still holds the token. If it has lost the token, it aborts the in-flight LLM call.
5. **Commit.** Values, review carry-over and `status='succeeded'` are written in **one transaction**, guarded by the token and an unexpired lease. A worker that stalled past its lease writes nothing (fencing).
6. **Failures are states.** LLM, network or invalid-JSON errors requeue with `dispatch_seq + 1` until 3 attempts are used, then the job becomes `failed` with `last_error`. An unparseable PDF fails immediately. **Retry** resets the attempt budget and can switch models. Postgres owns retries: BullMQ runs with `attempts: 1`.
7. **Recovery.** Every 2 s a sweeper requeues or fails `running` jobs whose lease expired. This is one atomic statement, safe to run from any number of workers.

**When one side fails:**
- **Redis flushed or down.** Nothing durable is lost. Queued work is re-dispatched from Postgres, and running work either finishes, or its lease expires and it is requeued.
- **Worker killed.** The lease expires and the job is retried or visibly failed. It can never sit in `extracting` forever.
- **Postgres down.** Uploads fail loudly with a 500. In-flight results can't commit, so the lease logic recovers them once Postgres is back.

These are covered by real integration tests in [apps/worker/src/lifecycle.test.ts](apps/worker/src/lifecycle.test.ts): `SIGKILL` of a worker process mid-LLM-call followed by `FLUSHALL`, a stale worker trying to commit, a redelivered completed job, retry exhaustion then manual retry, and heartbeat abort.

## Evidence validation (hallucination defense)

For every **expected** field (iterating the schema, not the model's output), [toRecords](packages/extraction/src/records.ts):

1. **Missing, null or empty value** → gap with the model's reason.
2. **Evidence must appear verbatim in this version's text.** Both sides are normalized for formatting only: whitespace and line breaks, NBSP, curly vs straight quotes, ligatures, soft hyphens. Case, digits, punctuation and currency are never touched, so `$2350` does not match `$2,350.00`. Otherwise the field is a gap (`EVIDENCE_NOT_IN_TEXT`).
3. **The value must be derivable from the quote.** A `lease_start` of 2025-03-01 quoted from "ending on February 28, 2027" becomes a gap (`VALUE_EVIDENCE_MISMATCH`). Spelled-out numbers like "twenty-four (24)" and long-form dates are understood.
4. A quote that matches more than once is kept, with an `AMBIGUOUS_EVIDENCE` warning, and the UI highlights every occurrence.

**Known limit:** a *real* quote attached to the *wrong* field passes all of these checks, for example `median_household_income: 2540` quoted from "Two-bedroom units averaged $2,540". That is semantic judgement, so the value stays pending for the human reviewer. A test pins this limitation rather than pretending it's solved.

## Open decisions and what I chose

| Decision | Choice | Why |
|---|---|---|
| Correction model | Annotation beside the value | The model's output stays auditable, and carry-over compares extracted values, never human edits |
| What "unchanged" means | Carry a review if **the old quote still appears verbatim in the new text and the newly extracted value equals the old extracted value**. Both versions being gaps with the same reason also carries. | Checking the *old* quote against the *new* text doesn't depend on where the model starts and ends its new quote, and survives the whole text shifting around. On the fixtures it yields exactly `due_date` and `total_amount`. **Limit:** if an old quote survives in a historical passage while the field's meaning changed but its value didn't, the review carries over wrongly. |
| Evidence unchanged but the new value differs | Pending, with a "same quote, different value" warning | Surfaces model disagreement rather than silently trusting either side |
| New version while the previous one is extracting | **Reject with 409**, row-locked, with the reason in the UI | Inheritance always has a settled predecessor and there are no superseded half-runs. If a version fails, the next one inherits from the last *successful* one. |
| Store parsed text or re-parse | Store raw and normalized text per version | Evidence for version N is checked against N's text forever, with no parser drift |
| Polling vs streaming | Poll every 2 s **only while** something is queued or extracting | Status changes a few times per document, so SSE would add connection state for nothing |
| Structured output | Anthropic `output_config.format` (JSON Schema); OpenRouter strict `json_schema` with `require_parameters` | Schema-valid JSON without forced tool calls, which current Claude models reject |
| Gaps | Reviewable: "confirm absent" or "fill in" | Every value, gaps included, can reach a reviewed state |

## Tests

Run with `pnpm test` (91 tests, about 30 s, Docker required). They focus on what is most likely to break:

- the job lifecycle under crashes, Redis flushes, stale workers, duplicates and retries;
- the revised-invoice carry-over end to end (exactly 2 values pending, the correction carried, v1 intact);
- validation against the **actual parser output** of the fixture PDFs, including a parser-drift guard;
- the API contracts: 202, 409 under concurrent uploads, review validation, model catalog fallback.

## Cut for time, and next steps

- **Real-LLM regression run.** The Anthropic and OpenRouter providers are implemented and unit-tested with mocked transports. The canned fixture responses are hand-written. Next: record real responses and replay them in tests.
- **No auth or reviewer identity.** Reviews are anonymous. Next: an auth provider and `reviewed_by`.
- **No OCR and no multi-page chunking.** Scanned PDFs fail visibly as "no extractable text".
- **The LLM call can't be cancelled from the UI.**
- **Highlighting runs on the client** with a whitespace-tolerant regex over the raw text, not on stored offsets.
- **Deployment and IaC** are not done yet.

## At 10,000 documents

- **Storage.** Move PDFs out of `bytea` into object storage (S3/GCS) and keep a key plus sha256 in Postgres.
- **Queries.** The list endpoint computes progress per request; keep a denormalized progress row per version, updated in the review transaction, and paginate.
- **Dispatcher and sweeper.** Batch with `FOR UPDATE SKIP LOCKED`; the `(status, lease_expires_at)` index already exists. Or replace the polling dispatcher with `LISTEN/NOTIFY`.
- **Concurrency and spend.** Scale workers horizontally (the design already allows many). Add per-provider rate limiting and concurrency caps, prompt caching of the static instructions, and the Batches API for bulk backfills (≈50% cost).
- **Quality.** Track gap rate per field and model, and review rate per value, as metrics. Build an eval set from reviewer corrections, since that data is already captured.
- **Retention.** Archive old attempts' raw responses.
