import { Link, useNavigate } from "react-router"
import type { DocumentSummary } from "@app/shared"
import { ChevronRightIcon, FileStackIcon, PlugZapIcon } from "lucide-react"

import { PageHeader } from "@/components/app-shell"
import { DocumentTypeTile } from "@/components/document-type"
import { ReviewProgressBar } from "@/components/review-progress"
import { StatusBadge } from "@/components/status-badge"
import { UploadDocumentDialog } from "@/components/upload-dialogs"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { DOCUMENT_TYPE_LABEL, plural, timeAgo } from "@/lib/format"
import { isInFlight, useDocuments } from "@/lib/queries"

function headline(docs: DocumentSummary[]) {
  const waiting = docs.reduce((n, d) => n + d.progress.pending, 0)
  const withWork = docs.filter((d) => d.progress.pending > 0).length
  const extracting = docs.filter((d) =>
    isInFlight(d.currentVersion.status)
  ).length
  const failed = docs.filter((d) => d.currentVersion.status === "failed").length

  const title =
    waiting > 0
      ? `${plural(waiting, "value")} waiting for review`
      : extracting > 0
        ? "Nothing to review yet"
        : "Everything is reviewed"

  const parts: string[] = []
  if (waiting > 0) parts.push(`Across ${plural(withWork, "document")}.`)
  if (extracting > 0)
    parts.push(`${plural(extracting, "document")} still extracting.`)
  if (failed > 0)
    parts.push(`${plural(failed, "extraction")} failed and can be retried.`)
  if (parts.length === 0)
    parts.push("Upload a revised PDF to check what changed.")

  return { title, description: parts.join(" ") }
}

function ReviewCell({ doc }: { doc: DocumentSummary }) {
  const status = doc.currentVersion.status
  if (isInFlight(status)) {
    return (
      <span className="text-sm text-muted-foreground">
        Values appear when extraction finishes
      </span>
    )
  }
  if (status === "failed") {
    return (
      <span className="text-sm text-destructive">
        {doc.currentVersion.lastError ?? "Extraction failed"}
      </span>
    )
  }
  const { pending, total } = doc.progress
  return (
    <div className="flex min-w-28 flex-col gap-2">
      <ReviewProgressBar progress={doc.progress} />
      <span className="text-xs text-muted-foreground">
        {pending > 0 ? (
          <>
            <span className="font-medium text-foreground tabular-nums">
              {pending}
            </span>{" "}
            of {total} need review
          </>
        ) : (
          `All ${total} reviewed`
        )}
      </span>
    </div>
  )
}

function DocumentsTable({ docs }: { docs: DocumentSummary[] }) {
  const navigate = useNavigate()
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-5">Document</TableHead>
            <TableHead className="hidden sm:table-cell">Version</TableHead>
            <TableHead className="w-[32%]">Review</TableHead>
            <TableHead className="hidden md:table-cell">Uploaded</TableHead>
            <TableHead className="hidden w-10 pr-5 sm:table-cell">
              <span className="sr-only">Open</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {docs.map((doc) => (
            <TableRow
              key={doc.id}
              className="cursor-pointer"
              onClick={() => void navigate(`/documents/${doc.id}`)}
            >
              <TableCell className="py-4 pl-5 whitespace-normal">
                <div className="flex items-center gap-3">
                  <DocumentTypeTile
                    type={doc.type}
                    className="hidden sm:flex"
                  />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <Link
                      to={`/documents/${doc.id}`}
                      className="font-medium underline-offset-4 hover:underline"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {doc.title}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                      {DOCUMENT_TYPE_LABEL[doc.type]}
                      <span className="sm:hidden">
                        , version {doc.currentVersion.version}
                      </span>
                    </span>
                    {doc.currentVersion.status === "extracted" ? null : (
                      <span className="mt-1 sm:hidden">
                        <StatusBadge status={doc.currentVersion.status} />
                      </span>
                    )}
                  </div>
                </div>
              </TableCell>
              <TableCell className="hidden sm:table-cell">
                <span className="flex items-center gap-2">
                  <span className="tabular-nums">
                    v{doc.currentVersion.version}
                  </span>
                  <StatusBadge status={doc.currentVersion.status} />
                </span>
              </TableCell>
              <TableCell className="whitespace-normal">
                <ReviewCell doc={doc} />
              </TableCell>
              <TableCell className="hidden text-sm text-muted-foreground md:table-cell">
                {timeAgo(doc.currentVersion.createdAt)}
              </TableCell>
              <TableCell className="hidden pr-5 text-muted-foreground sm:table-cell">
                <ChevronRightIcon aria-hidden="true" className="size-4" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3">
        <Skeleton className="h-9 w-80" />
        <Skeleton className="h-4 w-52" />
      </div>
      <div className="flex flex-col gap-px overflow-hidden rounded-xl border">
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-16 rounded-none" />
        ))}
      </div>
    </div>
  )
}

export function DocumentsListPage() {
  const { data: docs, isPending, isError, refetch } = useDocuments()

  if (isPending) return <ListSkeleton />

  if (isError || !docs) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <PlugZapIcon />
          </EmptyMedia>
          <EmptyTitle>The API isn't answering</EmptyTitle>
          <EmptyDescription>
            Start the stack with{" "}
            <code className="font-mono">docker compose up</code>, or run{" "}
            <code className="font-mono">pnpm dev</code> with Postgres and Redis
            up.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" onClick={() => void refetch()}>
            Try again
          </Button>
        </EmptyContent>
      </Empty>
    )
  }

  if (docs.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileStackIcon />
          </EmptyMedia>
          <EmptyTitle>No documents yet</EmptyTitle>
          <EmptyDescription>
            Upload an invoice, lease or market report. Each extracted value
            comes with the quote it was read from, ready for you to approve or
            correct.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <UploadDocumentDialog />
        </EmptyContent>
      </Empty>
    )
  }

  const { title, description } = headline(docs)

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title={title}
        description={description}
        actions={<UploadDocumentDialog />}
      />
      <DocumentsTable docs={docs} />
    </div>
  )
}
