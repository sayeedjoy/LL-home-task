import type { DocumentType } from "@app/shared"
import {
  ChartColumnIncreasingIcon,
  KeyRoundIcon,
  ReceiptTextIcon,
  type LucideIcon,
  type LucideProps,
} from "lucide-react"

import { cn } from "@/lib/utils"

const DOCUMENT_TYPE_ICON: Record<DocumentType, LucideIcon> = {
  invoice: ReceiptTextIcon,
  lease: KeyRoundIcon,
  market_report: ChartColumnIncreasingIcon,
}

/** The icon for a document type, wherever the type appears (list, header, upload). */
export function DocumentTypeIcon({
  type,
  ...props
}: { type: DocumentType } & LucideProps) {
  const Icon = DOCUMENT_TYPE_ICON[type]
  return <Icon aria-hidden="true" strokeWidth={1.75} {...props} />
}

/**
 * The document type as a small tile: the same mark in the list and on the
 * detail page, so a document is recognisable before its title is read.
 * Decorative; the type is always also written out next to it.
 */
export function DocumentTypeTile({
  type,
  size = "sm",
  className,
}: {
  type: DocumentType
  size?: "sm" | "lg"
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center border bg-card text-foreground/80",
        size === "sm" && "size-8 rounded-lg [&_svg]:size-4",
        size === "lg" &&
          "size-11 rounded-xl shadow-xs sm:size-12 [&_svg]:size-5 sm:[&_svg]:size-6",
        className
      )}
    >
      <DocumentTypeIcon type={type} />
    </span>
  )
}
