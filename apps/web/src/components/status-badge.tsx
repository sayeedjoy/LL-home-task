import type { ExtractionStatus, ValueState } from "@app/shared"
import { CheckIcon, ClockIcon, CornerDownRightIcon, OctagonXIcon, PencilIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Spinner } from "@/components/ui/spinner"
import { STATE_LABEL } from "@/lib/format"
import { cn } from "@/lib/utils"

const STATUS_LABEL: Record<ExtractionStatus, string> = {
  queued: "Queued",
  extracting: "Extracting",
  extracted: "Extracted",
  failed: "Failed",
}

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
      return (
        <Badge variant="outline" className="text-muted-foreground">
          <CheckIcon data-icon="inline-start" />
          {STATUS_LABEL.extracted}
        </Badge>
      )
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

export function StateDot({ state, className }: { state: ValueState | "gap"; className?: string }) {
  return (
    <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", STATE_DOT[state], className)} />
  )
}

/** Review state of one value. An unreviewed gap reads as a gap, not as plain "needs review". */
export function ValueStateBadge({ state, gap }: { state: ValueState; gap: boolean }) {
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
