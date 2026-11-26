import { z } from "zod";
import type { DocumentType, FieldType } from "./fields.js";
import type {
  ExtractionStatus,
  GapReason,
  ReviewKind,
  ReviewOrigin,
  ValueState,
  ValueWarning,
} from "./status.js";

// ---------- requests ----------

export const reviewRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), note: z.string().trim().max(2000).optional() }),
  z.object({
    action: z.literal("correct"),
    value: z.string().trim().min(1, "a corrected value is required").max(2000),
    note: z.string().trim().max(2000).optional(),
  }),
]);
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

export const modelChoiceSchema = z.object({
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
});
export type ModelChoice = z.infer<typeof modelChoiceSchema>;

// ---------- responses ----------

export interface ApiError {
  error: string;
  message: string;
  details?: unknown;
}

export interface Progress {
  total: number;
  pending: number;
  approved: number;
  corrected: number;
  carriedOver: number;
  /** Gaps (reviewed or not). A gap is also counted in exactly one of the four states above. */
  gaps: number;
}

export interface VersionSummary {
  id: string;
  version: number;
  status: ExtractionStatus;
  lastError: string | null;
  retryable: boolean;
  llmProvider: string;
  llmModel: string;
  createdAt: string;
}

export interface DocumentSummary {
  id: string;
  type: DocumentType;
  title: string;
  currentVersion: VersionSummary;
  progress: Progress;
}

export interface ReviewDto {
  id: string;
  kind: ReviewKind;
  correctedValue: string | null;
  note: string | null;
  origin: ReviewOrigin;
  carriedFromReviewId: string | null;
  createdAt: string;
}

export interface PreviousValueDto {
  version: number;
  valueNormalized: string | null;
  evidence: string | null;
  gapReason: GapReason | null;
  review: ReviewDto | null;
}

export interface ValueDto {
  id: string;
  fieldKey: string;
  fieldType: FieldType;
  valueRaw: string | null;
  valueNormalized: string | null;
  /** Corrected value if the current review is a correction, otherwise the extracted value. */
  effectiveValue: string | null;
  evidence: string | null;
  gapReason: GapReason | null;
  gapDetail: string | null;
  warnings: ValueWarning[];
  state: ValueState;
  review: ReviewDto | null;
  previous: PreviousValueDto | null;
}

export interface DocumentDetail extends DocumentSummary {
  /** The version being viewed (current unless a specific version was requested). */
  version: VersionSummary & {
    /** This version's normalized text; evidence strings are substrings of it. */
    text: string | null;
    /** Raw parser output (line breaks kept) for display; highlight evidence whitespace-insensitively. */
    rawText: string | null;
    values: ValueDto[];
  };
  versions: Pick<VersionSummary, "id" | "version" | "status" | "createdAt">[];
}

export interface VersionInProgressError extends ApiError {
  error: "VERSION_IN_PROGRESS";
  details: { currentVersion: number; status: ExtractionStatus };
}
