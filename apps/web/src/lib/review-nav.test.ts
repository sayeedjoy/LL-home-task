import type { ValueDto, ValueState } from "@app/shared"
import { describe, expect, it } from "vitest"

import { mergeOrder, nextPending, step } from "./review-nav"

function value(id: string, state: ValueState, gap = false): ValueDto {
  return {
    id,
    fieldKey: id,
    fieldType: "string",
    valueRaw: gap ? null : id,
    valueNormalized: gap ? null : id,
    effectiveValue: gap ? null : id,
    evidence: gap ? null : id,
    gapReason: gap ? "NOT_FOUND" : null,
    gapDetail: null,
    warnings: [],
    state,
    review: null,
    previous: null,
  }
}

describe("mergeOrder", () => {
  it("starts in attention order: pending, then pending gaps, then reviewed", () => {
    const values = [
      value("a", "approved"),
      value("b", "pending", true),
      value("c", "pending"),
    ]
    expect(mergeOrder(null, values)).toEqual(["c", "b", "a"])
  })

  it("keeps rows in place after a review instead of re-sorting under the cursor", () => {
    const first = mergeOrder(null, [
      value("a", "pending"),
      value("b", "pending"),
    ])
    const afterApprove = mergeOrder(first, [
      value("a", "approved"),
      value("b", "pending"),
    ])
    expect(afterApprove).toEqual(["a", "b"])
  })

  it("drops ids that disappeared and appends new ones in attention order", () => {
    const next = mergeOrder(
      ["a", "gone"],
      [value("a", "pending"), value("z", "approved"), value("y", "pending")]
    )
    expect(next).toEqual(["a", "y", "z"])
  })
})

describe("nextPending", () => {
  const ordered = [
    value("a", "pending"),
    value("b", "approved"),
    value("c", "pending"),
    value("d", "corrected"),
  ]

  it("skips reviewed rows", () => {
    expect(nextPending(ordered, "a")).toBe("c")
  })

  it("wraps around to the top", () => {
    expect(nextPending(ordered, "c")).toBe("a")
  })

  it("never returns the value just reviewed, even if its state is stale", () => {
    expect(
      nextPending([value("a", "pending"), value("b", "approved")], "a")
    ).toBeNull()
  })

  it("returns the first pending value when nothing is selected", () => {
    expect(nextPending(ordered, null)).toBe("a")
  })
})

describe("step", () => {
  const ids = ["a", "b", "c"]
  it("moves by one and stops at the ends", () => {
    expect(step(ids, "a", 1)).toBe("b")
    expect(step(ids, "c", 1)).toBe("c")
    expect(step(ids, "a", -1)).toBe("a")
  })
  it("starts at the top when nothing is selected", () => {
    expect(step(ids, null, 1)).toBe("a")
  })
})
