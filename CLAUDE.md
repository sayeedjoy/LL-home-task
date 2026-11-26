# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Take-home project (brief: `docs/take-home-assignment/README.md`): PDFs are uploaded, an LLM extracts typed fields with verbatim evidence quotes, a human reviews each value, and reviews carry over to a revised version when the evidence is unchanged. `SPEC.md` holds the design decisions, and `tasks/plan.md` and `tasks/todo.md` hold the build plan. The README explains the coordination design and the trade-offs in depth. Read it before changing the job lifecycle, validation or carry-over.

## Commands

pnpm workspace + Turborepo, Node >= 24. Run these from the root:

```sh
pnpm install
docker compose up -d postgres redis     # only for `pnpm dev`; tests start their own containers
pnpm build                              # required before tests: packages are consumed via dist/
pnpm test && pnpm lint && pnpm typecheck
pnpm dev                                # api :3000, worker, web :5173 (Vite proxies /api → :3000)
pnpm format                             # prettier
docker compose up --build               # full stack: UI :8080, API :3000; migrates and seeds v1 of the samples
```

Single package or single test (run `pnpm build` first so the dependency `dist/` folders are current; turbo's `test` task does this through `^build`):

```sh
pnpm --filter @app/extraction test
pnpm --filter @app/worker exec vitest run src/lifecycle.test.ts -t "FLUSHALL"
pnpm turbo run test --filter=@app/api   # builds dependencies first
```

Database: edit `packages/database/src/schema.ts`, then run `pnpm --filter @app/database db:generate` to produce a drizzle-kit migration in `packages/database/migrations/`. Never hand-edit the generated migrations. `migrate` and `seed` run from `dist/`.

Integration tests (database, api, worker) use Testcontainers (`@app/database/testing` → `startTestInfra`), so Docker must be running. Hook timeout is 180 s.

## Architecture

Dependencies point one way: `shared ← extraction ← database ← queue ← api/worker`. `web` depends only on `shared`. ESLint enforces this: `packages/extraction` may not import database, queue or HTTP libraries, and `packages/shared` may not import any `@app/*` package. Internal packages resolve through `exports` → `dist/`, so a change in a package is invisible to its consumers until that package is rebuilt (`pnpm dev` runs `tsc --watch` for the packages).

- **`packages/extraction` is pure logic.** It covers PDF → text (`unpdf`), normalization, evidence checks, value derivation, the prompt and JSON schema, the LLM providers (Anthropic, OpenRouter, Fixture) and the carry-over rule. Put any new decision logic here as a pure function and unit-test it against the real parser output in `test/fixtures/text/`.
- **`packages/database`** holds the Drizzle schema, the job state machine (`repos/jobs.ts`: claim, heartbeat, commit, sweep, all SQL-fenced), the read models (`repos/queries.ts`) and the seed.
- **`packages/queue`** contains the BullMQ wiring and the job-id rule (`<jobId>-<dispatch_seq>`).
- **`apps/api`** (Fastify) handles validation, upload, review and the model catalog (models.dev, with `models-snapshot.json` as the fallback; refresh it with `pnpm --filter @app/api snapshot:models`). The API never talks to Redis or the LLM.
- **`apps/worker`** runs the outbox dispatcher, the BullMQ consumer (`process-job.ts`), the lease sweeper and the heartbeat (`runtime.ts`).
- **`apps/web`** is Vite + React + TanStack Query, with shadcn/ui on Base UI and Tailwind v4. `src/components/ui` is shadcn-generated. The app always calls the API under `/api` (nginx proxies it in compose, Vite in dev).

### Invariants to preserve

- **Postgres is the source of truth. Redis only wakes workers.** An upload writes document + version + PDF + `queued` job in one transaction (transactional outbox) and returns 202. The dispatcher copies `queued` rows into BullMQ. Postgres owns retries (BullMQ `attempts: 1`, at most 3 attempts per job, then `failed`). Manual retry resets the budget and bumps `dispatch_seq`.
- **Fencing.** A claim issues an `attempt_token` and a lease timed by Postgres `now()`. The heartbeat, the commit and the sweeper are all conditional on the token and the lease. Values, carry-over reviews and `status='succeeded'` commit in **one** transaction. Each claim writes an `extraction_attempts` row with the prompt and the raw response.
- **Hallucination rule.** `toRecords` (`packages/extraction/src/records.ts`) iterates the *expected fields*, never the model output, and returns exactly one record per field. Evidence must appear verbatim in that version's normalized text. Normalization folds only whitespace, NBSP, curly quotes, ligatures and soft hyphens, never case, digits or punctuation. The value must be derivable from its quote, otherwise the field becomes a gap. A DB CHECK also enforces evidence-or-gap.
- **Corrections are annotations.** `extracted_values` is never mutated, and `reviews` is append-only (the latest one wins). Carry-over compares *extracted* values, never human edits.
- **Carry-over rule** (`packages/extraction/src/carry-over.ts`): a review carries over when it is the same field, the old quote still appears in the new normalized text and the extracted values are equal (or both are gaps with the same reason). On the invoice v1 → v2 fixtures, exactly `due_date` and `total_amount` must end up pending.
- **Versions are immutable**, and each one stores its own raw and normalized text. Uploading a new version while the current one is queued or extracting returns a structured 409 (document row lock).
- With no API key, the `fixture` provider returns canned responses, matched by a marker string in the document text (`fixture-provider.ts`). `FIXTURE_DELAY_MS` simulates latency for the kill/FLUSHALL drills in the README.

## Conventions

- TypeScript is strict ESM (`.js` import suffixes in Node packages). `no-explicit-any` and `consistent-type-imports` are errors.
- Prettier uses width 100 and double quotes. `apps/web` has its own Prettier config (no semicolons, width 80, Tailwind class sorting).
- The definition of done from `tasks/todo.md` is `pnpm lint && pnpm typecheck && pnpm test` green from the root, with one-line conventional commits.
