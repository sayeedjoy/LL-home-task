import { useMemo, useState } from "react"
import { Link, useNavigate, useParams } from "react-router"
import type { DocumentDetail, ModelChoice, Progress, ValueDto } from "@app/shared"
import { ArrowLeftIcon, OctagonXIcon, RotateCwIcon, SearchXIcon } from "lucide-react"

import { PageHeader } from "@/components/app-shell"
import { DocumentText } from "@/components/document-text"
import { ModelPicker, ProviderLogo } from "@/components/model-picker"
import { ReviewProgressBar, ReviewProgressLegend } from "@/components/review-progress"
import { StatusBadge } from "@/components/status-badge"
import { UploadVersionDialog } from "@/components/upload-dialogs"
import { ValueRow } from "@/components/value-row"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldLabel } from "@/components/ui/field"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { ApiRequestError } from "@/lib/api"
import { DOCUMENT_TYPE_LABEL, fieldLabel, isGap, plural, sortByAttention, timeAgo } from "@/lib/format"
import { findEvidence } from "@/lib/highlight"
import { isInFlight, useDocument, useRetry } from "@/lib/queries"

function progressOf(values: ValueDto[]): Progress {
  const p: Progress = { total: values.length, pending: 0, approved: 0, corrected: 0, carriedOver: 0, gaps: 0 }
  for (const v of values) {
    if (v.state === "pending") p.pending++
    else if (v.state === "approved") p.approved++
    else if (v.state === "corrected") p.corrected++
    else p.carriedOver++
    if (isGap(v)) p.gaps++
  }
  return p
}

function VersionSwitcher({ doc }: { doc: DocumentDetail }) {
  const navigate = useNavigate()
  const current = doc.currentVersion.version
  const items = doc.versions
    .slice()
    .sort((a, b) => b.version - a.version)
    .map((v) => ({
      value: String(v.version),
      label: v.version === current ? `Version ${v.version} (current)` : `Version ${v.version}`,
    }))

  if (items.length < 2) {
    return <Badge variant="secondary">Version {doc.version.version}</Badge>
  }

  return (
    <Select
      items={items}
      value={String(doc.version.version)}
      onValueChange={(next) => {
        if (!next) return
        const n = Number(next)
        void navigate(n === current ? `/documents/${doc.id}` : `/documents/${doc.id}/versions/${n}`)
      }}
    >
      <SelectTrigger size="sm" aria-label="Version" className="min-w-40">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

function RetryDialog({ doc }: { doc: DocumentDetail }) {
  const retry = useRetry(doc.id)
  const [open, setOpen] = useState(false)
  const [model, setModel] = useState<ModelChoice | undefined>({
    provider: doc.version.llmProvider,
    model: doc.version.llmModel,
  })

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button size="sm" variant="outline">
            <RotateCwIcon data-icon="inline-start" />
            Retry
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Retry extraction</DialogTitle>
          <DialogDescription>
            Version {doc.version.version} is queued again with a fresh set of attempts. You can switch models
            if this one keeps failing.
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="retry-model">Extraction model</FieldLabel>
          <ModelPicker id="retry-model" value={model} onChange={setModel} />
        </Field>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button
            disabled={retry.isPending}
            onClick={() =>
              retry.mutate(model, {
                onSuccess: () => {
                  setOpen(false)
                  toast.add({ title: "Retry queued", description: "Extraction will start shortly." })
                },
                onError: (e) =>
                  toast.add({
                    type: "error",
                    title: "Retry wasn't queued",
                    description: e instanceof ApiRequestError ? e.message : "The API couldn't be reached.",
                  }),
              })
            }
          >
            {retry.isPending ? <Spinner data-icon="inline-start" /> : <RotateCwIcon data-icon="inline-start" />}
            Retry extraction
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ExtractingPlaceholder({ doc }: { doc: DocumentDetail }) {
  return (
    <div className="flex flex-col gap-4 p-5" aria-busy="true">
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        {doc.version.status === "queued"
          ? "Waiting for a worker to pick this up."
          : `Reading the PDF and extracting fields with ${doc.version.llmModel}.`}
      </p>
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex flex-col gap-2 py-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-full max-w-sm" />
        </div>
      ))}
    </div>
  )
}

function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-9 w-72" />
        <Skeleton className="h-4 w-56" />
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
      </div>
    </div>
  )
}

export function DocumentDetailPage() {
  const params = useParams()
  const id = params.id ?? ""
  const requestedVersion = params.version ? Number(params.version) : undefined
  const { data: doc, isPending, error } = useDocument(id, requestedVersion)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const sorted = useMemo(() => (doc ? sortByAttention(doc.version.values) : []), [doc])
  const sourceText = doc?.version.rawText ?? doc?.version.text ?? null
  const matches = useMemo(() => {
    const map = new Map<string, ReturnType<typeof findEvidence>>()
    if (!sourceText) return map
    for (const v of sorted) map.set(v.id, v.evidence ? findEvidence(sourceText, v.evidence) : [])
    return map
  }, [sorted, sourceText])

  if (isPending) return <DetailSkeleton />

  if (error || !doc) {
    const notFound = error instanceof ApiRequestError && error.status === 404
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SearchXIcon />
          </EmptyMedia>
          <EmptyTitle>{notFound ? "Document not found" : "This document couldn't be loaded"}</EmptyTitle>
          <EmptyDescription>
            {notFound
              ? "It may have been removed, or the link has a typo."
              : "Check that the API is running, then reload the page."}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" nativeButton={false} render={<Link to="/" />}>
            Back to all documents
          </Button>
        </EmptyContent>
      </Empty>
    )
  }

  const isCurrent = doc.version.version === doc.currentVersion.version
  const inFlight = isInFlight(doc.version.status)
  const progress = isCurrent ? doc.progress : progressOf(doc.version.values)
  const selected = sorted.find((v) => v.id === selectedId) ?? sorted[0] ?? null
  const ranges = selected ? (matches.get(selected.id) ?? []) : []
  const toReview = progress.pending

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title={doc.title}
        description={
          doc.version.status === "extracted"
            ? toReview > 0
              ? `${plural(toReview, "value")} of ${progress.total} still ${toReview === 1 ? "needs" : "need"} review.`
              : `All ${progress.total} values are reviewed.`
            : undefined
        }
        actions={
          isCurrent ? (
            <UploadVersionDialog
              documentId={doc.id}
              title={doc.title}
              nextVersion={doc.currentVersion.version + 1}
              disabled={isInFlight(doc.currentVersion.status)}
            />
          ) : null
        }
      >
        <Button variant="link" size="sm" className="-ml-2.5 w-fit text-muted-foreground" nativeButton={false} render={<Link to="/" />}>
          <ArrowLeftIcon data-icon="inline-start" />
          All documents
        </Button>
      </PageHeader>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
        <Badge variant="outline">{DOCUMENT_TYPE_LABEL[doc.type]}</Badge>
        <VersionSwitcher doc={doc} />
        <StatusBadge status={doc.version.status} />
        <span className="flex items-center gap-1.5" title={`${doc.version.llmProvider} / ${doc.version.llmModel}`}>
          <ProviderLogo
            id={doc.version.llmProvider}
            url={`https://models.dev/logos/${encodeURIComponent(doc.version.llmProvider)}.svg`}
            className="size-3.5"
          />
          <span className="truncate font-mono text-xs">{doc.version.llmModel}</span>
        </span>
        <span className="text-xs">uploaded {timeAgo(doc.version.createdAt)}</span>
      </div>

      {!isCurrent ? (
        <Alert>
          <AlertTitle>You're viewing version {doc.version.version}</AlertTitle>
          <AlertDescription>
            Older versions are read-only, with the values and reviews they had at the time.
          </AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" nativeButton={false} render={<Link to={`/documents/${doc.id}`} />}>
              Go to version {doc.currentVersion.version}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {doc.version.status === "failed" ? (
        <Alert variant="destructive">
          <OctagonXIcon />
          <AlertTitle>Extraction failed</AlertTitle>
          <AlertDescription>
            {doc.version.lastError ?? "The worker gave up after its retry budget ran out."}
          </AlertDescription>
          {isCurrent && doc.version.retryable ? (
            <AlertAction>
              <RetryDialog doc={doc} />
            </AlertAction>
          ) : null}
        </Alert>
      ) : null}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <section aria-labelledby="values-heading" className="overflow-hidden rounded-xl border bg-card">
          <div className="flex flex-col gap-3 border-b px-4 py-4 sm:px-5">
            <h2 id="values-heading" className="text-sm font-medium">
              Extracted values
            </h2>
            {inFlight || doc.version.values.length === 0 ? null : (
              <>
                <ReviewProgressBar progress={progress} />
                <ReviewProgressLegend progress={progress} />
              </>
            )}
          </div>
          {inFlight ? (
            <ExtractingPlaceholder doc={doc} />
          ) : sorted.length === 0 ? (
            <p className="p-5 text-sm text-muted-foreground">
              {doc.version.status === "failed"
                ? "No values were saved for this version."
                : "This version has no values."}
            </p>
          ) : (
            <ul className="divide-y">
              {sorted.map((value) => (
                <ValueRow
                  key={value.id}
                  value={value}
                  selected={selected?.id === value.id}
                  onSelect={() => setSelectedId(value.id)}
                  matchCount={matches.get(value.id)?.length ?? 0}
                  readOnly={!isCurrent}
                />
              ))}
            </ul>
          )}
        </section>

        <section
          aria-labelledby="text-heading"
          className="flex flex-col overflow-hidden rounded-xl border bg-paper lg:sticky lg:top-20 lg:h-[calc(100svh-7rem)]"
        >
          <div className="flex items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
            <h2 id="text-heading" className="text-sm font-medium">
              Document text
            </h2>
            {selected?.evidence ? (
              <p className="truncate text-xs text-muted-foreground">
                {ranges.length > 1
                  ? `${ranges.length} matches for ${fieldLabel(selected.fieldKey)}`
                  : `Showing ${fieldLabel(selected.fieldKey)}`}
              </p>
            ) : null}
          </div>
          <div className="max-h-[70svh] min-h-0 flex-1 lg:max-h-none">
            <DocumentText
              text={sourceText}
              ranges={ranges}
              label={selected ? fieldLabel(selected.fieldKey) : null}
            />
          </div>
        </section>
      </div>
    </div>
  )
}
