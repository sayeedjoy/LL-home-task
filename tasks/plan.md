# Implementation Plan: Document Extraction & Review — V1

Source spec: [SPEC.md](../SPEC.md)
Task list: [tasks/todo.md](todo.md)
Deadline: 2026-11-28 23:59 UTC

## Overview

We build the system the spec describes, ordered by **risk to the graded behaviours**, not by layer. The job lifecycle (outbox, lease, fencing, sweeper, `FLUSHALL` survival) is the most likely thing to be wrong and the most heavily tested, so it is built and proven with integration tests before any UI exists. The pure extraction logic (normalization, evidence, derivation, carry-over) has no dependencies and is built test-first alongside it. The real LLM, the UI, and then the multi-provider model dropdown come after that. The dropdown is last because it is the one piece that can be dropped.

## Architecture Decisions (from the spec; recorded here so tasks don't re-decide them)

- **Postgres is the source of truth; Redis only wakes workers.** The API never touches Redis. A dispatcher in the worker reads queued jobs from Postgres (the outbox) and adds them to BullMQ under `jobId = <jobId>:<dispatch_seq>`.
- **Fencing by `attempt_token` + a Postgres-clock lease.** Every result commit is one transaction guarded by the token and the lease. A stale worker writes nothing.
- **Postgres owns retries.** BullMQ uses `attempts: 1` and removes jobs on completion or failure. The sweeper and failure paths move jobs between states in Postgres.
- **`packages/extraction` is pure.** It has no DB, queue, or HTTP imports, and its functions take text in and return results. That makes the hard logic unit-testable against the real fixture text.
- **A fixture LLM provider exists from day one.** Every integration test and the keyless `docker compose up` use it. Real providers come later and plug in behind the same interface.
- **Carry-over rule:** the extracted values are equal and the old quote still appears in the new text, or both versions have a gap with the same reason. Nothing else.

## Dependency Graph

```
T1 monorepo ─┬─ T2 compose skeleton ───────────────────────────────┐
             ├─ T3 schema+migrations+testcontainers ─┐              │
             └─ T4 normalize/evidence/derivation ─┐  │              │
                T5 response→records, fixture LLM ─┤  │              │
                T6 carry-over fn ─────────────────┤  │              │
                                                  ▼  ▼              │
                         T7 upload API (outbox, 409)                │
                         T8 worker happy path (dispatch/claim/commit)
                         T9 sweeper, retries, chaos tests           │
                         T10 read + review API                      │
                         T11 carry-over wired + v2 test             │
                         T12 seed + full compose ◄──────────────────┘
                         T13 Anthropic provider (real LLM)
                         T14–T16 UI
                         T17–T19 model catalog, OpenRouter, dropdown   (droppable)
                         T20–T21 README, final verification
```

**Parallel:** T4–T6 can run alongside T2 and T3. T14 (UI shell) can start once the `shared` API contracts from T7 and T10 exist.
**Sequential:** T3 → T7 → T8 → T9. Migrations and the job state machine have a single owner.

## Schedule (target, with a buffer at the end)

| When | Tasks | Exit condition |
|---|---|---|
| Wed 26 Nov (rest of day) | T1–T6 | Checkpoint A: turbo build/test/lint green, the pure logic passes tests on the fixture text |
| Thu 27 Nov AM | T7–T9 | Checkpoint B: kill + `FLUSHALL`, stale worker and duplicate-run tests green |
| Thu 27 Nov PM | T10–T13 | Checkpoint C: `docker compose up` seeds and extracts; v2 carry-over test green; one real Claude run |
| Fri 28 Nov AM | T14–T16 | Checkpoint D: the reviewer can do everything in the browser |
| Fri 28 Nov PM | T17–T19 if on schedule, then T20–T21 | Checkpoint E: README done, clean-clone verification, submission links |
| Fri 28 Nov ≥ 18:00 UTC | **Freeze.** README, video, gist only | |

**Cut line:** if Checkpoint D slips past Fri 14:00 UTC, drop T18 and T19 (OpenRouter and the dropdown). Keep a plain env-configured Anthropic model and record the cut in the README.

## Task List (summary; details in todo.md)

### Phase 1: Foundation
- [ ] T1 Monorepo skeleton with a working turbo pipeline
- [ ] T2 Docker Compose skeleton (pg, redis, migrate, api, worker, web stubs)
- [ ] T3 Drizzle schema, migrations, Testcontainers harness

### Phase 2: Pure extraction logic (test-first)
- [ ] T4 Normalization, evidence existence, value derivation
- [ ] T5 Field defs, prompt builder, response → one record per field, fixture provider
- [ ] T6 Carry-over decision function

### Checkpoint A

### Phase 3: Job lifecycle (highest risk)
- [ ] T7 Upload API: outbox transaction, 202, 409 for a version in progress
- [ ] T8 Worker happy path: dispatcher, claim, heartbeat, fenced commit
- [ ] T9 Sweeper, retry transitions, manual retry, chaos integration tests

### Checkpoint B

### Phase 4: Review backend
- [ ] T10 Read endpoints, review endpoint, progress
- [ ] T11 Carry-over in the commit transaction + revised invoice integration test
- [ ] T12 Seed service + full `docker compose up`
- [ ] T13 Anthropic provider + real-LLM run on all fixtures

### Checkpoint C

### Phase 5: Review UI
- [ ] T14 Web shell, document list with polling, upload dialog
- [ ] T15 Detail page: values beside quotes, approve/correct, gaps, highlight
- [ ] T16 New version (409 messaging), retry, previous-value display, version switcher

### Checkpoint D

### Phase 6: Model selection (droppable)
- [ ] T17 `GET /models` catalog with cache + snapshot; validation on upload and retry
- [ ] T18 OpenRouter provider
- [ ] T19 Model dropdown with logos

### Phase 7: Ship
- [ ] T20 README (brief §7) + `.env.example`
- [ ] T21 Final verification on a clean clone + submission checklist

### Checkpoint E

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| The JS PDF parser's text differs from `pdftotext` (line breaks, spacing), which breaks the expected quotes | High | In T4, capture the **actual parser output** for all 4 PDFs as test fixtures and write the tests against those, not against `pdftotext` |
| Testcontainers is slow or flaky on Windows Docker Desktop | Med | Reuse one container per test file and truncate tables between tests. If Testcontainers is blocked, fall back to a `compose.test.yml` |
| BullMQ worker behaviour after `FLUSHALL` (lost queue metadata, blocked connections) | High | T9 tests it explicitly. The dispatcher re-adds from Postgres, and workers reconnect. Recovery never relies on BullMQ's stalled-job handling |
| `turbo prune --docker` with pnpm makes slow or broken images | Med | Done in T2 while the repo is tiny; one multi-stage Dockerfile template shared by api and worker |
| A real LLM quotes text with different spacing or quote characters → false gaps | Med | Normalization covers this (T4). T13 runs all fixtures against a real model and records the gap rate |
| The LLM paraphrases instead of quoting | Med | The prompt says "copy the exact characters". Any paraphrase becomes a gap by design, and T13 measures how often it happens |
| Scope creep from the model dropdown | Med | Phase 6 comes after Checkpoint D, with a hard cut line |
| Running out of time for the README and video | High | Freeze at Fri 18:00 UTC. Write README notes as tasks complete (each task has a "README note" line) |

## Open Questions

None. Deployment is deliberately left until after Checkpoint E.
