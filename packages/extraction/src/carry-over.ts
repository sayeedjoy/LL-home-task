import type { GapReason, ValueWarning } from "@app/shared";
import { normalize } from "./normalize.js";

/** The same field in the previous version, with its current review (if any). */
export interface PreviousValue {
  valueNormalized: string | null;
  evidence: string | null;
  gapReason: GapReason | null;
  currentReviewId: string | null;
}

export interface NextValue {
  valueNormalized: string | null;
  evidence: string | null;
  gapReason: GapReason | null;
}

export type CarryOverDecision =
  | { action: "carry"; fromReviewId: string }
  | { action: "pending"; warnings: ValueWarning[] };

/**
 * Should the previous version's review apply to this field in the new version?
 *
 * Carry when the old passage still appears in the new text, the new quote cites that passage,
 * and the extracted values agree. Quote containment tolerates more or less context around the
 * evidence. Formatting normalization also lets older, normalized quotes participate.
 */
export function decideCarryOver(
  previous: PreviousValue | null,
  next: NextValue,
  nextNormalizedText: string,
): CarryOverDecision {
  if (!previous?.currentReviewId) return { action: "pending", warnings: [] };
  const reviewId = previous.currentReviewId;

  if (previous.gapReason || next.gapReason) return { action: "pending", warnings: [] };

  const previousQuote = normalize(previous.evidence ?? "");
  const nextQuote = normalize(next.evidence ?? "");
  const evidenceUnchanged =
    previousQuote.length > 0 && nextQuote.length > 0 &&
    nextNormalizedText.includes(previousQuote) &&
    (previousQuote.includes(nextQuote) || nextQuote.includes(previousQuote));
  const valueUnchanged = previous.valueNormalized === next.valueNormalized;

  if (evidenceUnchanged && valueUnchanged) return { action: "carry", fromReviewId: reviewId };
  if (evidenceUnchanged) return { action: "pending", warnings: ["DISAGREES_WITH_PREVIOUS_REVIEW"] };
  return { action: "pending", warnings: [] };
}
