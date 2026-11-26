import { sql } from "drizzle-orm";
import {
  check,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import {
  DOCUMENT_TYPES,
  GAP_REASONS,
  JOB_STATUSES,
  REVIEW_KINDS,
  REVIEW_ORIGINS,
  type ValueWarning,
} from "@app/shared";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const documentType = pgEnum("document_type", DOCUMENT_TYPES);
export const jobStatus = pgEnum("job_status", JOB_STATUSES);
export const failureKind = pgEnum("failure_kind", ["retryable", "terminal"]);
export const attemptOutcome = pgEnum("attempt_outcome", [
  "running",
  "succeeded",
  "failed",
  "abandoned",
]);
export const gapReason = pgEnum("gap_reason", GAP_REASONS);
export const reviewKind = pgEnum("review_kind", REVIEW_KINDS);
export const reviewOrigin = pgEnum("review_origin", REVIEW_ORIGINS);

export const documents = pgTable("documents", {
  id: text("id").primaryKey(),
  type: documentType("type").notNull(),
  title: text("title").notNull(),
  currentVersionId: uuid("current_version_id").references((): AnyPgColumn => documentVersions.id),
  createdAt: createdAt(),
});

export const documentVersions = pgTable(
  "document_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id),
    version: integer("version").notNull(),
    pdf: bytea("pdf").notNull(),
    pdfSha256: text("pdf_sha256").notNull(),
    /** Raw parser output, stored once per version so validation and review always use this version's text. */
    parsedText: text("parsed_text"),
    normalizedText: text("normalized_text"),
    createdAt: createdAt(),
  },
  (t) => [unique("document_versions_document_version_uq").on(t.documentId, t.version)],
);

/** The durable job + outbox row. 1:1 with a version. Redis only ever mirrors `queued` rows. */
export const extractionJobs = pgTable(
  "extraction_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentVersionId: uuid("document_version_id")
      .notNull()
      .unique()
      .references(() => documentVersions.id),
    status: jobStatus("status").notNull().default("queued"),
    /** Retry budget counter (1-based). Reset by manual retry. */
    attempt: integer("attempt").notNull().default(1),
    /** Strictly increasing on every (re)queue; part of the BullMQ jobId. Never reset. */
    dispatchSeq: integer("dispatch_seq").notNull().default(1),
    attemptToken: uuid("attempt_token"),
    workerId: text("worker_id"),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    lastError: text("last_error"),
    failureKind: failureKind("failure_kind"),
    llmProvider: text("llm_provider").notNull(),
    llmModel: text("llm_model").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("extraction_jobs_status_lease_idx").on(t.status, t.leaseExpiresAt),
    check(
      "extraction_jobs_running_has_lease",
      sql`${t.status} <> 'running' OR (${t.attemptToken} IS NOT NULL AND ${t.leaseExpiresAt} IS NOT NULL)`,
    ),
  ],
);

/** One row per claim: the debuggable record of what was sent to and returned by the LLM. */
export const extractionAttempts = pgTable("extraction_attempts", {
  id: uuid("id").primaryKey().defaultRandom(),
  jobId: uuid("job_id")
    .notNull()
    .references(() => extractionJobs.id),
  dispatchSeq: integer("dispatch_seq").notNull(),
  attempt: integer("attempt").notNull(),
  attemptToken: uuid("attempt_token").notNull().unique(),
  workerId: text("worker_id").notNull(),
  llmProvider: text("llm_provider").notNull(),
  llmModel: text("llm_model").notNull(),
  prompt: jsonb("prompt"),
  rawResponse: jsonb("raw_response"),
  outcome: attemptOutcome("outcome").notNull().default("running"),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

export const extractedValues = pgTable(
  "extracted_values",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentVersionId: uuid("document_version_id")
      .notNull()
      .references(() => documentVersions.id),
    extractionAttemptId: uuid("extraction_attempt_id")
      .notNull()
      .references(() => extractionAttempts.id),
    fieldKey: text("field_key").notNull(),
    fieldType: text("field_type").notNull(),
    valueRaw: text("value_raw"),
    valueNormalized: text("value_normalized"),
    evidence: text("evidence"),
    gapReason: gapReason("gap_reason"),
    gapDetail: text("gap_detail"),
    warnings: jsonb("warnings").$type<ValueWarning[]>().notNull().default([]),
    previousValueId: uuid("previous_value_id").references((): AnyPgColumn => extractedValues.id),
    createdAt: createdAt(),
  },
  (t) => [
    unique("extracted_values_version_field_uq").on(t.documentVersionId, t.fieldKey),
    // The hallucination rule, enforced by the database too: a value has evidence, a gap has no value.
    check(
      "extracted_values_value_xor_gap",
      sql`(${t.gapReason} IS NULL AND ${t.valueNormalized} IS NOT NULL AND ${t.evidence} IS NOT NULL)
          OR (${t.gapReason} IS NOT NULL AND ${t.valueNormalized} IS NULL AND ${t.valueRaw} IS NULL)`,
    ),
  ],
);

/** Append-only. The latest row per value is its current review. */
export const reviews = pgTable(
  "reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    valueId: uuid("value_id")
      .notNull()
      .references(() => extractedValues.id),
    kind: reviewKind("kind").notNull(),
    correctedValue: text("corrected_value"),
    note: text("note"),
    origin: reviewOrigin("origin").notNull().default("human"),
    carriedFromReviewId: uuid("carried_from_review_id").references((): AnyPgColumn => reviews.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("reviews_value_created_idx").on(t.valueId, t.createdAt),
    check(
      "reviews_corrected_has_value",
      sql`${t.kind} <> 'corrected' OR ${t.correctedValue} IS NOT NULL`,
    ),
    check(
      "reviews_carried_has_source",
      sql`${t.origin} <> 'carried_over' OR ${t.carriedFromReviewId} IS NOT NULL`,
    ),
  ],
);
