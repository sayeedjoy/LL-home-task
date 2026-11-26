import { useEffect, useMemo, useRef } from "react"
import { FileTextIcon } from "lucide-react"

import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { segment, type Range } from "@/lib/highlight"

/**
 * The parsed document, set like a page. The selected value's quote is marked
 * with the highlighter; an ambiguous quote marks every occurrence.
 */
export function DocumentText({
  text,
  ranges,
  label,
}: {
  text: string | null
  ranges: Range[]
  label: string | null
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const segments = useMemo(() => (text ? segment(text, ranges) : []), [text, ranges])

  // Scroll only this pane (scrollIntoView would also scroll the page).
  useEffect(() => {
    const container = containerRef.current
    const first = container?.querySelector<HTMLElement>("mark[data-match='0']")
    if (!container || !first) return
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    const offset =
      first.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop -
      container.clientHeight / 3
    container.scrollTo({ top: Math.max(0, offset), behavior: reduce ? "auto" : "smooth" })
  }, [segments])

  if (!text) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileTextIcon />
          </EmptyMedia>
          <EmptyTitle>No text yet</EmptyTitle>
          <EmptyDescription>
            The document text appears here once the PDF has been parsed.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  return (
    <div ref={containerRef} className="h-full overflow-y-auto overscroll-contain">
      <div
        aria-live="polite"
        className="sr-only"
      >
        {label && ranges.length > 0
          ? `Highlighted ${ranges.length} ${ranges.length === 1 ? "match" : "matches"} for ${label}`
          : ""}
      </div>
      <article className="mx-auto max-w-[68ch] px-6 py-8 font-serif text-[0.95rem] leading-[1.75] whitespace-pre-wrap text-foreground/90 sm:px-10">
        {segments.map((s, i) =>
          s.match === null ? (
            <span key={i}>{s.text}</span>
          ) : (
            <mark key={i} data-match={s.match} data-active="true" className="evidence-mark">
              {s.text}
            </mark>
          )
        )}
      </article>
    </div>
  )
}
