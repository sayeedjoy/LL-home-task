import type { PreviousValueDto, ValueDto } from "@app/shared"
import { describe, expect, it } from "vitest"

import { describeChange } from "./format"

type Current = Pick<
  ValueDto,
  "fieldType" | "valueNormalized" | "gapReason" | "previous"
>

function current(
  valueNormalized: string | null,
  previous: PreviousValueDto | null
): Current {
  return {
    fieldType: "money",
    valueNormalized,
    gapReason: valueNormalized === null ? "NOT_FOUND" : null,
    previous,
  }
}

function prev(
  valueNormalized: string | null,
  corrected?: string
): PreviousValueDto {
  return {
    version: 1,
    valueNormalized,
    evidence: valueNormalized,
    gapReason: valueNormalized === null ? "NOT_FOUND" : null,
    review: corrected
      ? {
          id: "r1",
          kind: "corrected",
          carriedFromReviewId: null,
          correctedValue: corrected,
          note: null,
          origin: "human",
          createdAt: "2026-11-26T00:00:00Z",
        }
      : null,
  }
}

describe("describeChange", () => {
  it("is null on a first version", () => {
    expect(describeChange(current("10.00", null))).toBeNull()
  })

  it("flags a changed extracted value and shows what it was", () => {
    expect(describeChange(current("6126.45", prev("5230.29")))).toMatchObject({
      kind: "changed",
      version: 1,
      was: "$5,230.29",
    })
  })

  it("compares extracted values, not the earlier correction", () => {
    // v1 extracted 10, a human corrected it to 12; v2 extracts 10 again: unchanged extraction.
    expect(
      describeChange(current("10.00", prev("10.00", "12.00")))
    ).toMatchObject({
      kind: "unchanged",
      was: "$12.00",
    })
  })

  it("distinguishes a value that went missing from one that was found", () => {
    expect(describeChange(current(null, prev("5.00")))?.kind).toBe(
      "now_missing"
    )
    expect(describeChange(current("5.00", prev(null)))?.kind).toBe("now_found")
    expect(describeChange(current(null, prev(null)))?.kind).toBe(
      "still_missing"
    )
  })

  it("keeps a reviewer's fill-in of an earlier gap", () => {
    expect(describeChange(current("5.00", prev(null, "4.00")))).toMatchObject({
      kind: "now_found",
      was: "$4.00",
    })
  })
})
