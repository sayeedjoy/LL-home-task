CREATE TYPE "public"."attempt_outcome" AS ENUM('running', 'succeeded', 'failed', 'abandoned');--> statement-breakpoint
CREATE TYPE "public"."document_type" AS ENUM('invoice', 'lease', 'market_report');--> statement-breakpoint
CREATE TYPE "public"."failure_kind" AS ENUM('retryable', 'terminal');--> statement-breakpoint
CREATE TYPE "public"."gap_reason" AS ENUM('NOT_FOUND', 'EVIDENCE_NOT_IN_TEXT', 'EMPTY_EVIDENCE', 'TYPE_INVALID', 'VALUE_EVIDENCE_MISMATCH', 'MISSING_FROM_RESPONSE');--> statement-breakpoint
CREATE TYPE "public"."job_status" AS ENUM('queued', 'running', 'succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."review_kind" AS ENUM('approved', 'corrected');--> statement-breakpoint
CREATE TYPE "public"."review_origin" AS ENUM('human', 'carried_over');--> statement-breakpoint
CREATE TABLE "document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" text NOT NULL,
	"version" integer NOT NULL,
	"pdf" "bytea" NOT NULL,
	"pdf_sha256" text NOT NULL,
	"parsed_text" text,
	"normalized_text" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_versions_document_version_uq" UNIQUE("document_id","version")
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" text PRIMARY KEY NOT NULL,
	"type" "document_type" NOT NULL,
	"title" text NOT NULL,
	"current_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "extracted_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_version_id" uuid NOT NULL,
	"extraction_attempt_id" uuid NOT NULL,
	"field_key" text NOT NULL,
	"field_type" text NOT NULL,
	"value_raw" text,
	"value_normalized" text,
	"evidence" text,
	"gap_reason" "gap_reason",
	"gap_detail" text,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"previous_value_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "extracted_values_version_field_uq" UNIQUE("document_version_id","field_key"),
	CONSTRAINT "extracted_values_value_xor_gap" CHECK (("extracted_values"."gap_reason" IS NULL AND "extracted_values"."value_normalized" IS NOT NULL AND "extracted_values"."evidence" IS NOT NULL)
          OR ("extracted_values"."gap_reason" IS NOT NULL AND "extracted_values"."value_normalized" IS NULL AND "extracted_values"."value_raw" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "extraction_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"dispatch_seq" integer NOT NULL,
	"attempt" integer NOT NULL,
	"attempt_token" uuid NOT NULL,
	"worker_id" text NOT NULL,
	"llm_provider" text NOT NULL,
	"llm_model" text NOT NULL,
	"prompt" jsonb,
	"raw_response" jsonb,
	"outcome" "attempt_outcome" DEFAULT 'running' NOT NULL,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "extraction_attempts_attempt_token_unique" UNIQUE("attempt_token")
);
--> statement-breakpoint
CREATE TABLE "extraction_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_version_id" uuid NOT NULL,
	"status" "job_status" DEFAULT 'queued' NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"dispatch_seq" integer DEFAULT 1 NOT NULL,
	"attempt_token" uuid,
	"worker_id" text,
	"heartbeat_at" timestamp with time zone,
	"lease_expires_at" timestamp with time zone,
	"last_error" text,
	"failure_kind" "failure_kind",
	"llm_provider" text NOT NULL,
	"llm_model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "extraction_jobs_document_version_id_unique" UNIQUE("document_version_id"),
	CONSTRAINT "extraction_jobs_running_has_lease" CHECK ("extraction_jobs"."status" <> 'running' OR ("extraction_jobs"."attempt_token" IS NOT NULL AND "extraction_jobs"."lease_expires_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"value_id" uuid NOT NULL,
	"kind" "review_kind" NOT NULL,
	"corrected_value" text,
	"note" text,
	"origin" "review_origin" DEFAULT 'human' NOT NULL,
	"carried_from_review_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reviews_corrected_has_value" CHECK ("reviews"."kind" <> 'corrected' OR "reviews"."corrected_value" IS NOT NULL),
	CONSTRAINT "reviews_carried_has_source" CHECK ("reviews"."origin" <> 'carried_over' OR "reviews"."carried_from_review_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_current_version_id_document_versions_id_fk" FOREIGN KEY ("current_version_id") REFERENCES "public"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extracted_values" ADD CONSTRAINT "extracted_values_document_version_id_document_versions_id_fk" FOREIGN KEY ("document_version_id") REFERENCES "public"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extracted_values" ADD CONSTRAINT "extracted_values_extraction_attempt_id_extraction_attempts_id_fk" FOREIGN KEY ("extraction_attempt_id") REFERENCES "public"."extraction_attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extracted_values" ADD CONSTRAINT "extracted_values_previous_value_id_extracted_values_id_fk" FOREIGN KEY ("previous_value_id") REFERENCES "public"."extracted_values"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extraction_attempts" ADD CONSTRAINT "extraction_attempts_job_id_extraction_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."extraction_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extraction_jobs" ADD CONSTRAINT "extraction_jobs_document_version_id_document_versions_id_fk" FOREIGN KEY ("document_version_id") REFERENCES "public"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_value_id_extracted_values_id_fk" FOREIGN KEY ("value_id") REFERENCES "public"."extracted_values"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_carried_from_review_id_reviews_id_fk" FOREIGN KEY ("carried_from_review_id") REFERENCES "public"."reviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "extraction_jobs_status_lease_idx" ON "extraction_jobs" USING btree ("status","lease_expires_at");--> statement-breakpoint
CREATE INDEX "reviews_value_created_idx" ON "reviews" USING btree ("value_id","created_at");