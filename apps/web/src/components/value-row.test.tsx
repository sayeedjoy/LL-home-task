import type { ValueDto } from "@app/shared"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { ValueRow } from "./value-row"

describe("ValueRow", () => {
  it.each(["corrected", "carried_over"] as const)("keeps the source gap reason visible when %s", (state) => {
    const value: ValueDto = {
      id: "income",
      fieldKey: "median_household_income",
      fieldType: "money",
      valueRaw: null,
      valueNormalized: null,
      effectiveValue: "72000",
      evidence: null,
      gapReason: "NOT_FOUND",
      gapDetail: "The report does not state household income.",
      warnings: [],
      state,
      review: {
        id: "review",
        kind: "corrected",
        correctedValue: "72000",
        note: null,
        origin: state === "carried_over" ? "carried_over" : "human",
        carriedFromReviewId: state === "carried_over" ? "earlier-review" : null,
        createdAt: "2026-11-27T00:00:00.000Z",
      },
      previous: null,
    }

    const html = renderToStaticMarkup(
      <ValueRow
        value={value}
        selected={false}
        onSelect={vi.fn()}
        matchCount={0}
        readOnly
        correcting={false}
        onCorrectingChange={vi.fn()}
        approving={false}
        approveDisabled={false}
        onApprove={vi.fn()}
        onCorrected={vi.fn()}
      />
    )

    expect(html).toContain("$72,000.00")
    expect(html).toContain("The report does not state household income.")
  })
})
