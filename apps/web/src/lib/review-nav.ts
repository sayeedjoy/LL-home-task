import type { ValueDto } from "@app/shared"

import { sortByAttention } from "@/lib/format"

/**
 * Row order for the values list. The first render uses attention order; after
 * that, rows keep their place when their state changes, so a review never
 * moves the list under the cursor. New ids are appended in attention order.
 */
export function mergeOrder(
  previous: readonly string[] | null,
  values: ValueDto[]
): string[] {
  const sorted = sortByAttention(values).map((v) => v.id)
  if (!previous) return sorted
  const present = new Set(sorted)
  const kept = previous.filter((id) => present.has(id))
  const seen = new Set(kept)
  return [...kept, ...sorted.filter((id) => !seen.has(id))]
}

/**
 * The next pending value after `fromId`, wrapping to the top. `fromId` itself
 * is never returned: it is usually the value that was just reviewed, and its
 * state in `ordered` may not have refreshed yet.
 */
export function nextPending(
  ordered: ValueDto[],
  fromId: string | null
): string | null {
  const start = fromId ? ordered.findIndex((v) => v.id === fromId) : -1
  for (let i = 1; i <= ordered.length; i++) {
    const candidate = ordered[(start + i) % ordered.length]
    if (candidate && candidate.id !== fromId && candidate.state === "pending")
      return candidate.id
  }
  return null
}

/** Move the selection by one row, stopping at either end. */
export function step(
  ids: readonly string[],
  fromId: string | null,
  delta: 1 | -1
): string | null {
  if (ids.length === 0) return null
  const index = fromId ? ids.indexOf(fromId) : -1
  if (index === -1) return ids[0] ?? null
  return ids[Math.min(ids.length - 1, Math.max(0, index + delta))] ?? null
}
