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
  gapReason: GapReason | null;
}

export type CarryOverDecision =
  | { action: "carry"; fromReviewId: string }
  | { action: "pending"; warnings: ValueWarning[] };

/**
 * Should the previous version's review apply to this field in the new version?
 *
 * Carry when the old quote still appears verbatim in the new text AND the model extracted the same
 * value (compared on extracted values, never on human corrections). Checking the *old* quote
 * against the new text makes this independent of where the model starts and ends its new quote.
 * Both-gap with the same reason also carries ("confirmed absent" or a filled-in value).
 *
 * Known limitation: an old quote surviving in a historical passage of the new version while the
 * field's meaning changed, but its value did not, carries over wrongly.
 */
export function decideCarryOver(
  previous: PreviousValue | null,
  next: NextValue,
  nextNormalizedText: string,
): CarryOverDecision {
  if (!previous?.currentReviewId) return { action: "pending", warnings: [] };
  const reviewId = previous.currentReviewId;

  if (previous.gapReason || next.gapReason) {
    return previous.gapReason && previous.gapReason === next.gapReason
      ? { action: "carry", fromReviewId: reviewId }
      : { action: "pending", warnings: [] };
  }

  const evidenceUnchanged =
    previous.evidence !== null && nextNormalizedText.includes(normalize(previous.evidence));
  const valueUnchanged = previous.valueNormalized === next.valueNormalized;

  if (evidenceUnchanged && valueUnchanged) return { action: "carry", fromReviewId: reviewId };
  if (evidenceUnchanged) return { action: "pending", warnings: ["DISAGREES_WITH_PREVIOUS_REVIEW"] };
  return { action: "pending", warnings: [] };
}
