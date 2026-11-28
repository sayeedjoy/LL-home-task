# Extraction Review

PDFs go in, an LLM extracts typed fields, and a human reviews every value against the exact quote it came from. When a revised PDF arrives, reviews whose evidence didn't change carry over, and only the changed values come back for review.

The design decisions are in [SPEC.md](SPEC.md) and the build plan is in [tasks/](tasks/).

## Run it

```sh
docker compose up --build
```

- UI: <http://localhost:8080> · API: <http://localhost:3000>
- Compose starts Postgres and Redis, runs the migrations, and **seeds version 1** of the three sample documents. The API, the worker and the web app then come up.
- **For real LLM extraction**, copy `.env.example` to `.env` before starting Compose and set `ANTHROPIC_API_KEY`. The default is `anthropic/claude-sonnet-5-5`. To use OpenRouter as the default, set `OPENROUTER_API_KEY` and `LLM_PROVIDER=openrouter`. Uploads and retries also let you pick another configured model.
- **For the offline demo**, start Compose with no key or set `LLM_PROVIDER=fixture`. This mode uses canned responses for the supplied PDFs. Use a configured LLM for other PDFs.

**Dokploy.** Use Docker Compose with `./docker-compose.yml` as the Compose Path, and route your domain to `web` on container port `80`. The base file publishes no host ports. Local `docker compose up` loads `docker-compose.override.yml` automatically to publish the ports above.

### What to click first

1. Open **Invoice — Meridian Office Supplies**. Each value sits beside its quote, and clicking a value highlights that quote in the document text. Correct the vendor name to `Meridian Office Supplies, LLC` and approve the other four fields.
2. Click **New version** and choose `docs/take-home-assignment/fixtures/documents/invoice-001.v2.pdf`. The page polls while it extracts. In fixture mode, **2 of 5 values need review** (due date and total), each with its v1 value and review. The other three carry over, including the vendor correction. Use the version switcher to view v1 read-only.
3. Open the **market report**. `median_household_income` is a **gap**: the report never states it, so there is no value. You can confirm it as absent or fill it in.

### Break it on purpose

```sh
FIXTURE_DELAY_MS=30000 docker compose up -d worker     # make "the LLM" slow
# upload a version using the fixture model, then while it shows "Extracting":
docker compose kill worker
docker compose exec redis redis-cli FLUSHALL
FIXTURE_DELAY_MS=0 docker compose up -d worker
# ~30s later (lease expiry) the document completes; attempt 1 is recorded as "abandoned".
```

Uploading a new version while one is still extracting returns **409** with the reason, and the UI shows it.

### Develop

Start Postgres and Redis in Compose and run the application processes on the host. Use Node 24 or later and the pnpm version pinned in `package.json`.

```sh
pnpm install
docker compose up -d --wait postgres redis
export DATABASE_URL=postgres://app:app@127.0.0.1:5432/app
export REDIS_URL=redis://127.0.0.1:6379
pnpm build
pnpm --filter @app/database migrate
pnpm --filter @app/database seed
pnpm dev
```

The web app runs at <http://localhost:5173> and proxies requests to the API at <http://localhost:3000>. In PowerShell, set the URLs with `$env:DATABASE_URL = '…'` and `$env:REDIS_URL = '…'`. Export any LLM settings in the same shell before seeding and starting the apps. Compose's `.env` applies to Compose services.

Run `pnpm test`, `pnpm lint`, and `pnpm typecheck` from the repo root. Integration tests use Testcontainers and start their own Postgres and Redis instances.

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
- **Corrections are annotations.** The extracted value stays available beside the corrected value. The latest review defines the state (`pending`, `approved`, `corrected` or `carried_over`). The API accepts new reviews only on the current version. It locks the same document row as version uploads so prior reviews are settled before carry-over.

## How extraction is coordinated

**Postgres decides what work exists. Redis only wakes workers up.**

1. **Upload.** The API validates the model against its local cache or bundled snapshot. A remote refresh runs in the background. One transaction writes the document, the version with the PDF and a `queued` job row, then the API returns **202**. The worker handles Redis dispatch and LLM extraction.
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
2. **Evidence must appear verbatim in this version's raw parsed text.** The worker sends the raw text to the model, checks the returned quote character for character and stores the exact quote. A changed line break, punctuation mark or digit produces an `EVIDENCE_NOT_IN_TEXT` gap when the returned quote is absent.
3. **The value must be derivable from the quote.** A `lease_start` of 2025-03-01 quoted from "ending on February 28, 2027" becomes a gap (`VALUE_EVIDENCE_MISMATCH`). Spelled-out numbers like "twenty-four (24)" and long-form dates are understood.
4. A quote that matches more than once is kept, with an `AMBIGUOUS_EVIDENCE` warning, and the UI highlights every occurrence.

**Known limit:** a *real* quote attached to the *wrong* field passes all of these checks, for example `median_household_income: 2540` quoted from "Two-bedroom units averaged $2,540". That is semantic judgement, so the value stays pending for the human reviewer. A test pins this limitation rather than pretending it's solved.

## Open decisions and what I chose

| Decision | Choice | Why |
|---|---|---|
| Correction model | Annotation beside the value | The model's output stays auditable, and carry-over compares extracted values, never human edits |
| What "unchanged" means | The extracted values agree, the old quote survives in the new text, and one quote contains the other after formatting normalization. Gaps stay pending in the new version. | Containment tolerates added or removed context and shifted text. Checking both quotes keeps a surviving historical passage from carrying a review for a distinct new quote. Repeated identical quotes remain ambiguous. |
| Evidence unchanged but the new value differs | Pending, with a "same quote, different value" warning | Surfaces model disagreement rather than silently trusting either side |
| New version while the previous one is extracting | **Reject with 409**, row-locked, with the reason in the UI | Inheritance always has a settled predecessor and there are no superseded half-runs. If a version fails, the next one inherits from the last *successful* one. |
| Store parsed text or re-parse | Store raw and normalized text per version | Evidence for version N is checked against N's text forever, with no parser drift |
| Polling vs streaming | Poll every 2 s **only while** something is queued or extracting | Status changes a few times per document, so SSE would add connection state for nothing |
| Structured output | Anthropic `output_config.format` (JSON Schema); OpenRouter strict `json_schema` with `require_parameters` | Schema-valid JSON without forced tool calls, which current Claude models reject |
| Gaps | Confirm absent or fill in a value. Keep the original gap reason visible. | Reviewers can complete the version while preserving why the extraction left the field blank. |

## Tests

Run with `pnpm test` and Docker running. The tests cover:

- the job lifecycle under crashes, Redis flushes, stale workers, duplicates and retries;
- the revised-invoice carry-over end to end (exactly 2 values pending, the correction carried, v1 intact);
- validation against the **actual parser output** of the fixture PDFs, including a parser-drift guard;
- 202 uploads, local model validation during catalog refresh, and 409 responses for concurrent version uploads and historical review writes;
- visible gap reasons after a reviewer fills in a value.

## Cut for time, and next steps

- **Real-LLM regression run.** The Anthropic and OpenRouter providers are implemented and unit-tested with mocked transports. The canned fixture responses are hand-written. Next: record real responses and replay them in tests.
- **No auth or reviewer identity.** Reviews are anonymous. Next: an auth provider and `reviewed_by`.
- **No OCR and no multi-page chunking.** Scanned PDFs fail visibly as "no extractable text".
- **The LLM call can't be cancelled from the UI.**
- **Highlighting runs on the client** against the stored raw text. Older normalized quotes use a formatting-tolerant fallback.
- **Deployment and IaC** are not done yet.

## At 10,000 documents

- **Storage.** Move PDFs out of `bytea` into object storage (S3/GCS) and keep a key plus sha256 in Postgres.
- **Queries.** The list endpoint computes progress per request; keep a denormalized progress row per version, updated in the review transaction, and paginate.
- **Dispatcher and sweeper.** Batch with `FOR UPDATE SKIP LOCKED`; the `(status, lease_expires_at)` index already exists. Or replace the polling dispatcher with `LISTEN/NOTIFY`.
- **Concurrency and spend.** Scale workers horizontally (the design already allows many). Add per-provider rate limiting and concurrency caps, prompt caching of the static instructions, and the Batches API for bulk backfills (≈50% cost).
- **Quality.** Track gap rate per field and model, and review rate per value, as metrics. Build an eval set from reviewer corrections, since that data is already captured.
- **Retention.** Archive old attempts' raw responses.
