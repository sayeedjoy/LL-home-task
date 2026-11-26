import type {
  DocumentType,
  FieldType,
  GapReason,
  Progress,
  ReviewDto,
  ValueDto,
  ValueState,
  ValueWarning,
} from "@app/shared"

export const DOCUMENT_TYPE_LABEL: Record<DocumentType, string> = {
  invoice: "Invoice",
  lease: "Lease",
  market_report: "Market report",
}

const FIELD_LABEL_OVERRIDES: Record<string, string> = {
  average_rent_1br: "Average rent (1 BR)",
  year_over_year_rent_growth: "Year-over-year rent growth",
  term_months: "Term (months)",
}

/** `due_date` → "Due date". */
export function fieldLabel(key: string): string {
  const override = FIELD_LABEL_OVERRIDES[key]
  if (override) return override
  const words = key.split("_").join(" ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export const GAP_REASON_LABEL: Record<GapReason, string> = {
  NOT_FOUND: "Not found in the document",
  EVIDENCE_NOT_IN_TEXT: "Quoted text isn't in the document",
  EMPTY_EVIDENCE: "No quote was given",
  TYPE_INVALID: "Value has the wrong type",
  VALUE_EVIDENCE_MISMATCH: "Quote doesn't support the value",
  MISSING_FROM_RESPONSE: "Model didn't return this field",
}

export const WARNING_LABEL: Record<ValueWarning, string> = {
  AMBIGUOUS_EVIDENCE: "Quote appears more than once",
  DISAGREES_WITH_PREVIOUS_REVIEW: "Differs from the earlier review",
}

export const STATE_LABEL: Record<ValueState, string> = {
  pending: "Needs review",
  approved: "Approved",
  corrected: "Corrected",
  carried_over: "Carried over",
}

export function isGap(value: Pick<ValueDto, "gapReason">): boolean {
  return value.gapReason !== null
}

/**
 * Attention order: unreviewed values, then unreviewed gaps, then everything
 * already reviewed. Field order is kept within each group.
 */
export function attentionRank(value: ValueDto): number {
  if (value.state !== "pending") return 2
  return isGap(value) ? 1 : 0
}

export function sortByAttention(values: ValueDto[]): ValueDto[] {
  return values
    .map((value, index) => ({ value, index }))
    .sort(
      (a, b) =>
        attentionRank(a.value) - attentionRank(b.value) || a.index - b.index
    )
    .map(({ value }) => value)
}

const moneyFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
})
const dateFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
})

/** Human display for a normalized value; falls back to the raw string. */
export function displayValue(type: FieldType, value: string | null): string {
  if (value === null || value === "") return "—"
  if (type === "money") {
    const n = Number(value)
    return Number.isFinite(n) ? moneyFormat.format(n) : value
  }
  if (type === "percent") return `${value}%`
  if (type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return dateFormat.format(new Date(`${value}T00:00:00Z`))
  }
  return value
}

export type ChangeKind =
  "changed" | "unchanged" | "now_missing" | "now_found" | "still_missing"

export interface Change {
  kind: ChangeKind
  version: number
  /** What the reviewer saw last time: the corrected value if there was one, else the extracted one. */
  was: string | null
  review: ReviewDto | null
}

function changeKind(
  nowGap: boolean,
  wasGap: boolean,
  sameValue: boolean
): ChangeKind {
  if (nowGap && wasGap) return "still_missing"
  if (nowGap) return "now_missing"
  if (wasGap) return "now_found"
  return sameValue ? "unchanged" : "changed"
}

/**
 * How a value differs from the same field in the previous version. Like the
 * carry-over rule, it compares *extracted* values, never human corrections.
 */
export function describeChange(
  value: Pick<
    ValueDto,
    "fieldType" | "valueNormalized" | "gapReason" | "previous"
  >
): Change | null {
  const previous = value.previous
  if (!previous) return null
  const nowGap = value.gapReason !== null
  const wasGap = previous.gapReason !== null
  const kind = changeKind(
    nowGap,
    wasGap,
    previous.valueNormalized === value.valueNormalized
  )
  const shown = previous.review?.correctedValue ?? previous.valueNormalized
  return {
    kind,
    version: previous.version,
    was:
      wasGap && !previous.review?.correctedValue
        ? null
        : displayValue(value.fieldType, shown),
    review: previous.review,
  }
}

export function reviewSummary(review: ReviewDto | null): string {
  if (!review) return "not reviewed"
  const verb = review.kind === "approved" ? "approved" : "corrected"
  return review.origin === "carried_over" ? `${verb}, carried over` : verb
}

export function needsReview(progress: Progress): number {
  return progress.pending
}

export function reviewedCount(progress: Progress): number {
  return progress.approved + progress.corrected + progress.carriedOver
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" })

export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000)
  const abs = Math.abs(seconds)
  if (abs < 60) return relative.format(seconds, "second")
  if (abs < 3600) return relative.format(Math.round(seconds / 60), "minute")
  if (abs < 86400) return relative.format(Math.round(seconds / 3600), "hour")
  return relative.format(Math.round(seconds / 86400), "day")
}

export function formatCost(perMillion: number | null): string {
  if (perMillion === null) return "?"
  if (perMillion === 0) return "free"
  return `$${perMillion < 1 ? perMillion.toFixed(2) : perMillion.toFixed(perMillion % 1 === 0 ? 0 : 2)}`
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}
