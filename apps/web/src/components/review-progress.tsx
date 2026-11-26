import type { Progress } from "@app/shared"

import { StateDot } from "@/components/status-badge"
import { plural } from "@/lib/format"
import { cn } from "@/lib/utils"

const SEGMENTS = [
  { key: "pending", label: "need review", className: "bg-state-pending" },
  { key: "approved", label: "approved", className: "bg-state-approved" },
  { key: "corrected", label: "corrected", className: "bg-state-corrected" },
  { key: "carriedOver", label: "carried over", className: "bg-state-carried" },
] as const

/**
 * One bar, split by review state. Every value (gaps included) is in exactly one
 * state, so the segments always add up to the total.
 */
export function ReviewProgressBar({
  progress,
  className,
}: {
  progress: Progress
  className?: string
}) {
  const total = progress.total || 1
  const label = SEGMENTS.map((s) => `${progress[s.key]} ${s.label}`).join(", ")
  return (
    <div
      role="img"
      aria-label={`${plural(progress.total, "value")}: ${label}`}
      className={cn("flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-muted", className)}
    >
      {progress.total > 0
        ? SEGMENTS.map((s) =>
            progress[s.key] > 0 ? (
              <span
                key={s.key}
                className={cn("h-full transition-[width] duration-500 ease-out", s.className)}
                style={{ width: `${(progress[s.key] / total) * 100}%` }}
              />
            ) : null
          )
        : null}
    </div>
  )
}

/** Legend with counts, used on the detail page. */
export function ReviewProgressLegend({ progress }: { progress: Progress }) {
  const items = [
    { state: "pending" as const, count: progress.pending, label: "need review" },
    { state: "approved" as const, count: progress.approved, label: "approved" },
    { state: "corrected" as const, count: progress.corrected, label: "corrected" },
    { state: "carried_over" as const, count: progress.carriedOver, label: "carried over" },
  ]
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((item) => (
        <li key={item.state} className="flex items-center gap-1.5">
          <StateDot state={item.state} />
          <span className="font-medium text-foreground tabular-nums">{item.count}</span>
          {item.label}
        </li>
      ))}
      {progress.gaps > 0 ? (
        <li className="flex items-center gap-1.5">
          <StateDot state="gap" />
          <span className="font-medium text-foreground tabular-nums">{progress.gaps}</span>
          {progress.gaps === 1 ? "gap" : "gaps"}
        </li>
      ) : null}
    </ul>
  )
}
