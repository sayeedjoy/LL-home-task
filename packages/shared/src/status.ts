export const JOB_STATUSES = ["queued", "running", "succeeded", "failed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Status as exposed by the API (brief wording). */
export const EXTRACTION_STATUSES = ["queued", "extracting", "extracted", "failed"] as const;
export type ExtractionStatus = (typeof EXTRACTION_STATUSES)[number];

export function toExtractionStatus(status: JobStatus): ExtractionStatus {
  switch (status) {
    case "queued":
      return "queued";
    case "running":
      return "extracting";
    case "succeeded":
      return "extracted";
    case "failed":
      return "failed";
  }
}

export const GAP_REASONS = [
  "NOT_FOUND",
  "EVIDENCE_NOT_IN_TEXT",
  "EMPTY_EVIDENCE",
  "TYPE_INVALID",
  "VALUE_EVIDENCE_MISMATCH",
  "MISSING_FROM_RESPONSE",
] as const;
export type GapReason = (typeof GAP_REASONS)[number];

export const VALUE_WARNINGS = ["AMBIGUOUS_EVIDENCE", "DISAGREES_WITH_PREVIOUS_REVIEW"] as const;
export type ValueWarning = (typeof VALUE_WARNINGS)[number];

export const REVIEW_KINDS = ["approved", "corrected"] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];

export const REVIEW_ORIGINS = ["human", "carried_over"] as const;
export type ReviewOrigin = (typeof REVIEW_ORIGINS)[number];

export const VALUE_STATES = ["pending", "approved", "corrected", "carried_over"] as const;
export type ValueState = (typeof VALUE_STATES)[number];
