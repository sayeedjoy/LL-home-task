import type { ExtractionStatus, ValueState } from "@app/shared"
import {
  CheckIcon,
  ClockIcon,
  CornerDownRightIcon,
  OctagonXIcon,
  PencilIcon,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Spinner } from "@/components/ui/spinner"
import { STATE_LABEL } from "@/lib/format"
import { cn } from "@/lib/utils"

const STATUS_LABEL: Record<Exclude<ExtractionStatus, "extracted">, string> = {
  queued: "Queued",
  extracting: "Extracting",
  failed: "Failed",
}

/**
 * Extraction status, shown only when it needs attention. "Extracted" is the
 * normal resting state, so it renders nothing rather than a badge on every row.
 */
export function StatusBadge({ status }: { status: ExtractionStatus }) {
  switch (status) {
    case "queued":
      return (
        <Badge variant="outline">
          <ClockIcon data-icon="inline-start" />
          {STATUS_LABEL.queued}
        </Badge>
      )
    case "extracting":
      return (
        <Badge variant="secondary">
          <Spinner data-icon="inline-start" />
          {STATUS_LABEL.extracting}
        </Badge>
      )
    case "extracted":
      return null
    case "failed":
      return (
        <Badge variant="destructive">
          <OctagonXIcon data-icon="inline-start" />
          {STATUS_LABEL.failed}
        </Badge>
      )
  }
}

const STATE_DOT: Record<ValueState | "gap", string> = {
  pending: "bg-state-pending",
  gap: "bg-state-gap",
  approved: "bg-state-approved",
  corrected: "bg-state-corrected",
  carried_over: "bg-state-carried",
}

export function StateDot({
  state,
  className,
}: {
  state: ValueState | "gap"
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-2 shrink-0 rounded-full",
        STATE_DOT[state],
        className
      )}
    />
  )
}

/** Review state of one value. An unreviewed gap reads as a gap, not as plain "needs review". */
export function ValueStateBadge({
  state,
  gap,
}: {
  state: ValueState
  gap: boolean
}) {
  if (state === "pending") {
    return gap ? (
      <Badge variant="destructive">Gap to review</Badge>
    ) : (
      <Badge>{STATE_LABEL.pending}</Badge>
    )
  }
  const icon =
    state === "approved" ? (
      <CheckIcon data-icon="inline-start" />
    ) : state === "corrected" ? (
      <PencilIcon data-icon="inline-start" />
    ) : (
      <CornerDownRightIcon data-icon="inline-start" />
    )
  return (
    <Badge variant="outline">
      {icon}
      {STATE_LABEL[state]}
    </Badge>
  )
}
