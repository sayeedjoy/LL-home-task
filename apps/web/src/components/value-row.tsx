import { useState, type FormEvent } from "react"
import type { FieldType, PreviousValueDto, ValueDto } from "@app/shared"
import { CheckIcon, HistoryIcon, PencilIcon, TextSearchIcon, TriangleAlertIcon } from "lucide-react"

import { StateDot, ValueStateBadge } from "@/components/status-badge"
import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { ApiRequestError } from "@/lib/api"
import {
  displayValue,
  fieldLabel,
  GAP_REASON_LABEL,
  isGap,
  reviewSummary,
  WARNING_LABEL,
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

function PreviousValue({ previous, type }: { previous: PreviousValueDto; type: FieldType }) {
  const was = previous.gapReason
    ? "a gap"
    : displayValue(type, previous.review?.correctedValue ?? previous.valueNormalized)
  return (
    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <HistoryIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
      <span>
        In version {previous.version} this was <span className="font-medium text-foreground">{was}</span>{" "}
        ({reviewSummary(previous.review)}
        {previous.review?.note ? `: "${previous.review.note}"` : ""})
      </span>
    </p>
  )
}

function CorrectForm({
  value,
  onDone,
}: {
  value: ValueDto
  onDone: () => void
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
        body: { action: "correct", value: corrected.trim(), note: note.trim() || undefined },
      },
      {
        onSuccess: onDone,
        onError: (e) =>
          setError(e instanceof ApiRequestError ? e.message : "The correction wasn't saved."),
      }
    )
  }

  return (
    <form
      onSubmit={submit}
      onClick={(e) => e.stopPropagation()}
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
            className="font-mono"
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
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={review.isPending}>
          {review.isPending ? <Spinner data-icon="inline-start" /> : null}
          {isGap(value) ? "Save value" : "Save correction"}
        </Button>
      </div>
    </form>
  )
}

export function ValueRow({
  value,
  selected,
  onSelect,
  matchCount,
  readOnly,
}: {
  value: ValueDto
  selected: boolean
  onSelect: () => void
  /** How many times the quote was found in the displayed text. */
  matchCount: number
  readOnly: boolean
}) {
  const review = useReview()
  const [correcting, setCorrecting] = useState(false)
  const gap = isGap(value)
  const reviewed = value.state !== "pending"
  const corrected = value.review?.kind === "corrected"
  const dotState = value.state === "pending" && gap ? "gap" : value.state

  function approve() {
    review.mutate(
      { valueId: value.id, body: { action: "approve" } },
      {
        onError: (e) =>
          toast.add({
            type: "error",
            title: "Approval wasn't saved",
            description: e instanceof ApiRequestError ? e.message : "The API couldn't be reached.",
          }),
      }
    )
  }

  return (
    <li
      data-selected={selected}
      onClick={onSelect}
      className={cn(
        "group/row relative flex flex-col gap-3 px-4 py-4 transition-colors sm:px-5",
        "before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:rounded-full before:bg-transparent before:transition-colors",
        "data-[selected=true]:bg-accent/50 data-[selected=true]:before:bg-primary",
        reviewed && !selected && "opacity-80 hover:opacity-100"
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <StateDot state={dotState} />
          <h3 className="truncate text-sm font-medium">{fieldLabel(value.fieldKey)}</h3>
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
          <p className="font-mono text-lg leading-tight font-medium tracking-tight break-words">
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
                <span className="font-mono line-through decoration-destructive/60">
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

      {value.previous ? (
        <div className="pl-4">
          <PreviousValue previous={value.previous} type={value.fieldType} />
        </div>
      ) : null}

      {value.warnings.length > 0 ? (
        <ul className="flex flex-col gap-1 pl-4">
          {value.warnings.map((w) => (
            <li key={w} className="flex items-center gap-1.5 text-xs text-state-corrected">
              <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
              {WARNING_LABEL[w]}
            </li>
          ))}
        </ul>
      ) : null}

      {readOnly ? null : correcting ? (
        <div className="pl-4">
          <CorrectForm value={value} onDone={() => setCorrecting(false)} />
        </div>
      ) : (
        <div className="flex flex-wrap gap-2 pl-4" onClick={(e) => e.stopPropagation()}>
          {value.review?.kind === "approved" ? null : (
            <Button
              size="sm"
              variant={reviewed ? "ghost" : "default"}
              disabled={review.isPending}
              onClick={approve}
            >
              {review.isPending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <CheckIcon data-icon="inline-start" />
              )}
              {approveLabel(gap, corrected)}
            </Button>
          )}
          <Button
            size="sm"
            variant={reviewed ? "ghost" : "outline"}
            onClick={() => {
              onSelect()
              setCorrecting(true)
            }}
          >
            <PencilIcon data-icon="inline-start" />
            {gap ? "Fill in value" : "Correct"}
          </Button>
        </div>
      )}
    </li>
  )
}
