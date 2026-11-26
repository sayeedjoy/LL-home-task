import { useState, type FormEvent } from "react"
import type { FieldType, ValueDto } from "@app/shared"
import {
  CheckIcon,
  DiffIcon,
  HistoryIcon,
  PencilIcon,
  TextSearchIcon,
  TriangleAlertIcon,
} from "lucide-react"

import { StateDot, ValueStateBadge } from "@/components/status-badge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { ApiRequestError } from "@/lib/api"
import {
  describeChange,
  displayValue,
  fieldLabel,
  GAP_REASON_LABEL,
  isGap,
  reviewSummary,
  WARNING_LABEL,
  type Change,
} from "@/lib/format"
import { useReview } from "@/lib/queries"
import { cn } from "@/lib/utils"

const VALUE_HINT: Record<FieldType, string> = {
  string: "Text as it should read",
  date: "YYYY-MM-DD",
  money: "Amount, e.g. 2350.00",
  number: "Number, e.g. 24",
  percent: "Percent without the sign, e.g. 4.2",
}

function approveLabel(gap: boolean, corrected: boolean): string {
  if (corrected) return gap ? "Mark absent instead" : "Use extracted value"
  return gap ? "Confirm absent" : "Approve"
}

/** Values that differ from the previous version get a tag next to the field name. */
function isDifferent(change: Change | null): boolean {
  return (
    change?.kind === "changed" ||
    change?.kind === "now_found" ||
    change?.kind === "now_missing"
  )
}

/** What the same field looked like in the previous version, phrased by how it changed. */
function ChangeNote({ change }: { change: Change }) {
  const summary = reviewSummary(change.review)
  const note = change.review?.note ? `: "${change.review.note}"` : ""
  const was = <span className="font-medium text-foreground">{change.was}</span>

  let body
  switch (change.kind) {
    case "changed":
      body = (
        <>
          Version {change.version} had{" "}
          <span className="font-medium text-foreground tabular-nums line-through decoration-muted-foreground/70">
            {change.was}
          </span>{" "}
          ({summary}
          {note})
        </>
      )
      break
    case "unchanged":
      body =
        change.review?.kind === "corrected" ? (
          <>
            Same as version {change.version}, where a reviewer corrected it to{" "}
            {was}
            {note}
          </>
        ) : (
          <>
            Same as version {change.version} ({summary}
            {note})
          </>
        )
      break
    case "now_missing":
      body = (
        <>
          Version {change.version} had {was} ({summary}
          {note})
        </>
      )
      break
    case "now_found":
      body = (
        <>
          Missing in version {change.version}
          {change.was ? <>, where a reviewer filled in {was}</> : null}
        </>
      )
      break
    case "still_missing":
      body = (
        <>
          Also missing in version {change.version}
          {change.was ? (
            <>, where a reviewer filled in {was}</>
          ) : (
            ` (${summary}${note})`
          )}
        </>
      )
      break
  }

  return (
    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <HistoryIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
      <span>{body}</span>
    </p>
  )
}

function CorrectForm({
  value,
  onCancel,
  onSaved,
}: {
  value: ValueDto
  onCancel: () => void
  onSaved: () => void
}) {
  const review = useReview()
  const [corrected, setCorrected] = useState(value.effectiveValue ?? "")
  const [note, setNote] = useState("")
  const [error, setError] = useState<string | null>(null)
  const inputId = `correct-${value.id}`

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!corrected.trim()) {
      setError("Enter the corrected value.")
      return
    }
    review.mutate(
      {
        valueId: value.id,
        body: {
          action: "correct",
          value: corrected.trim(),
          note: note.trim() || undefined,
        },
      },
      {
        onSuccess: onSaved,
        onError: (e) =>
          setError(
            e instanceof ApiRequestError
              ? e.message
              : "The correction wasn't saved."
          ),
      }
    )
  }

  return (
    <form
      onSubmit={submit}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault()
          onCancel()
        }
      }}
      className="flex flex-col gap-4 rounded-lg border bg-muted/40 p-4"
    >
      <FieldGroup className="gap-4">
        <Field data-invalid={error ? true : undefined}>
          <FieldLabel htmlFor={inputId}>
            {isGap(value) ? "Value" : "Corrected value"}
          </FieldLabel>
          <Input
            id={inputId}
            autoFocus
            value={corrected}
            placeholder={VALUE_HINT[value.fieldType]}
            aria-invalid={error ? true : undefined}
            className="tabular-nums"
            onChange={(e) => {
              setCorrected(e.currentTarget.value)
              setError(null)
            }}
          />
          {error ? <FieldError>{error}</FieldError> : null}
        </Field>
        <Field>
          <FieldLabel htmlFor={`${inputId}-note`}>Note (optional)</FieldLabel>
          <Textarea
            id={`${inputId}-note`}
            rows={2}
            value={note}
            placeholder="Why it changed, for whoever reads this next"
            onChange={(e) => setNote(e.currentTarget.value)}
          />
        </Field>
      </FieldGroup>
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onCancel}
          aria-keyshortcuts="Escape"
        >
          Cancel
          <KeyHint>Esc</KeyHint>
        </Button>
        <Button type="submit" size="sm" disabled={review.isPending}>
          {review.isPending ? <Spinner data-icon="inline-start" /> : null}
          {isGap(value) ? "Save value" : "Save correction"}
        </Button>
      </div>
    </form>
  )
}

/**
 * Shortcut hint inside a button; only on devices with a fine pointer. Hidden from
 * assistive tech, which gets the shortcut from the button's `aria-keyshortcuts`.
 */
function KeyHint({
  children,
  onPrimary,
}: {
  children: string
  onPrimary?: boolean
}) {
  return (
    <Kbd
      aria-hidden="true"
      className={cn(
        "-mr-1 hidden pointer-fine:inline-flex",
        onPrimary && "bg-primary-foreground/20 text-primary-foreground"
      )}
    >
      {children}
    </Kbd>
  )
}

export function ValueRow({
  value,
  selected,
  onSelect,
  matchCount,
  readOnly,
  correcting,
  onCorrectingChange,
  approving,
  approveDisabled,
  onApprove,
  onCorrected,
}: {
  value: ValueDto
  selected: boolean
  onSelect: () => void
  /** How many times the quote was found in the displayed text. */
  matchCount: number
  readOnly: boolean
  correcting: boolean
  onCorrectingChange: (open: boolean) => void
  /** An approval for this value is in flight. */
  approving: boolean
  /** Some approval is in flight; approvals run one at a time so auto-advance stays predictable. */
  approveDisabled: boolean
  onApprove: () => void
  onCorrected: () => void
}) {
  const gap = isGap(value)
  const reviewed = value.state !== "pending"
  const corrected = value.review?.kind === "corrected"
  const dotState = value.state === "pending" && gap ? "gap" : value.state
  const change = describeChange(value)
  // Open decisions always show their actions; settled ones only when selected.
  const showActions = !readOnly && !correcting && (!reviewed || selected)
  const showKeys = selected && !reviewed

  return (
    <li
      id={`value-${value.id}`}
      data-selected={selected}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
      className={cn(
        "group/row relative flex scroll-my-4 flex-col gap-3 px-4 py-4 transition-colors sm:px-5",
        "before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:rounded-full before:bg-transparent before:transition-colors",
        "data-[selected=true]:bg-accent/50 data-[selected=true]:before:bg-primary",
        reviewed && !selected && "opacity-80 hover:opacity-100"
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <StateDot state={dotState} />
          <h3 className="truncate text-sm font-medium">
            {fieldLabel(value.fieldKey)}
          </h3>
          {isDifferent(change) ? (
            <Badge variant="outline" className="shrink-0">
              <DiffIcon data-icon="inline-start" />
              Changed
            </Badge>
          ) : null}
        </div>
        <ValueStateBadge state={value.state} gap={gap} />
      </div>

      <div className="flex flex-col gap-1 pl-4">
        {gap && !corrected ? (
          <p className="text-sm">
            <span className="font-medium text-destructive">No value.</span>{" "}
            <span className="text-muted-foreground">
              {value.gapReason ? GAP_REASON_LABEL[value.gapReason] : null}
              {value.gapDetail ? `: ${value.gapDetail}` : null}
            </span>
          </p>
        ) : (
          <p className="text-lg leading-tight font-semibold tracking-tight break-words tabular-nums">
            {displayValue(value.fieldType, value.effectiveValue)}
          </p>
        )}
        {corrected ? (
          <p className="text-xs text-muted-foreground">
            {gap ? (
              <>Filled in by the reviewer. The model found no value.</>
            ) : (
              <>
                Extracted as{" "}
                <span className="tabular-nums line-through decoration-destructive/60">
                  {displayValue(value.fieldType, value.valueNormalized)}
                </span>
              </>
            )}
            {value.review?.note ? <>. Note: {value.review.note}</> : null}
          </p>
        ) : null}
      </div>

      {value.evidence ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onSelect()
          }}
          className="ml-4 flex items-start gap-2 rounded-md text-left font-serif text-sm leading-relaxed text-pretty outline-offset-2"
          aria-label={`Show the quote for ${fieldLabel(value.fieldKey)} in the document`}
        >
          <TextSearchIcon
            aria-hidden="true"
            className="mt-1 size-3.5 shrink-0 text-muted-foreground"
          />
          <span>
            <mark className="evidence-mark" data-active={selected}>
              {value.evidence}
            </mark>
            {matchCount === 0 ? (
              <span className="ml-1.5 font-sans text-xs text-muted-foreground">
                (not located in this view)
              </span>
            ) : null}
          </span>
        </button>
      ) : null}

      {change ? (
        <div className="pl-4">
          <ChangeNote change={change} />
        </div>
      ) : null}

      {value.warnings.length > 0 ? (
        <ul className="flex flex-col gap-1 pl-4">
          {value.warnings.map((w) => (
            <li
              key={w}
              className="flex items-center gap-1.5 text-xs text-state-corrected"
            >
              <TriangleAlertIcon
                aria-hidden="true"
                className="size-3.5 shrink-0"
              />
              {WARNING_LABEL[w]}
            </li>
          ))}
        </ul>
      ) : null}

      {!readOnly && correcting ? (
        <div className="pl-4">
          <CorrectForm
            value={value}
            onCancel={() => onCorrectingChange(false)}
            onSaved={onCorrected}
          />
        </div>
      ) : null}

      {showActions ? (
        <div
          className="flex flex-wrap gap-2 pl-4"
          onClick={(e) => e.stopPropagation()}
        >
          {value.review?.kind === "approved" ? null : (
            <Button
              size="sm"
              variant={reviewed ? "ghost" : "default"}
              disabled={approveDisabled}
              aria-keyshortcuts={showKeys ? "a" : undefined}
              onClick={() => {
                onSelect()
                onApprove()
              }}
            >
              {approving ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <CheckIcon data-icon="inline-start" />
              )}
              {approveLabel(gap, corrected)}
              {showKeys ? <KeyHint onPrimary>A</KeyHint> : null}
            </Button>
          )}
          <Button
            size="sm"
            variant={reviewed ? "ghost" : "outline"}
            aria-keyshortcuts={selected ? "c" : undefined}
            onClick={() => {
              onSelect()
              onCorrectingChange(true)
            }}
          >
            <PencilIcon data-icon="inline-start" />
            {gap ? "Fill in value" : "Correct"}
            {selected ? <KeyHint>C</KeyHint> : null}
          </Button>
        </div>
      ) : null}
    </li>
  )
}
