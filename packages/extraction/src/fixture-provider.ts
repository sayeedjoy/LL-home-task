import type { LlmOutput } from "./records.js";
import { LlmError, type LlmProvider, type LlmRequest, type LlmResponse } from "./provider.js";

/**
 * Deterministic stand-in for an LLM, used by tests and by `docker compose up` without an API key.
 * Canned responses are recognised by a distinctive marker in the document text. Quote boundaries
 * deliberately differ between invoice v1 and v2 to exercise carry-over robustness.
 */
export const FIXTURE_RESPONSES: { marker: string; output: LlmOutput }[] = [
  {
    marker: "INVOICE (REVISED)",
    output: {
      fields: [
        { field: "invoice_number", value: "INV-2025-0847", evidence: "INV-2025-0847", reason: null },
        { field: "issue_date", value: "2025-09-14", evidence: "Issue Date: 2025-09-14", reason: null },
        { field: "due_date", value: "2025-11-13", evidence: "Due Date: 2025-11-13", reason: null },
        { field: "vendor_name", value: "Meridian Office Supplies LLC", evidence: "MERIDIAN OFFICE SUPPLIES LLC\n482 Commerce Way", reason: null },
        { field: "total_amount", value: "6126.45", evidence: "Total Due: $6,126.45", reason: null },
      ],
    },
  },
  {
    marker: "Invoice Number: INV-2025-0847",
    output: {
      fields: [
        { field: "invoice_number", value: "INV-2025-0847", evidence: "Invoice Number: INV-2025-0847", reason: null },
        { field: "issue_date", value: "2025-09-14", evidence: "Issue Date: 2025-09-14", reason: null },
        { field: "due_date", value: "2025-10-14", evidence: "Due Date: 2025-10-14", reason: null },
        { field: "vendor_name", value: "Meridian Office Supplies LLC", evidence: "MERIDIAN OFFICE SUPPLIES LLC", reason: null },
        { field: "total_amount", value: "5230.29", evidence: "Total Due: $5,230.29", reason: null },
      ],
    },
  },
  {
    marker: "RESIDENTIAL LEASE AGREEMENT",
    output: {
      fields: [
        { field: "tenant_name", value: "Dana Okafor", evidence: 'Dana Okafor ("Tenant")', reason: null },
        { field: "monthly_rent", value: "2350.00", evidence: "monthly rent of $2,350.00, due on\nthe first day", reason: null },
        { field: "security_deposit", value: "3525.00", evidence: "the sum of $3,525.00 as a security deposit", reason: null },
        { field: "lease_start", value: "2025-03-01", evidence: "commencing on March 1, 2025", reason: null },
        { field: "term_months", value: "24", evidence: "twenty-four (24)\nmonths", reason: null },
      ],
    },
  },
  {
    marker: "EASTPORT RENTAL MARKET REPORT",
    output: {
      fields: [
        { field: "report_quarter", value: "Q3 2025", evidence: "Reporting Period: Q3 2025", reason: null },
        { field: "market_area", value: "Eastport-Harborview Submarket", evidence: "Market Area: Eastport-Harborview Submarket", reason: null },
        { field: "vacancy_rate", value: "4.2", evidence: "The overall vacancy rate declined to 4.2%", reason: null },
        { field: "average_rent_1br", value: "1985", evidence: "Average asking rent for a one-bedroom unit reached $1,985 per month", reason: null },
        { field: "year_over_year_rent_growth", value: "3.8", evidence: "a year-over-year increase of 3.8%", reason: null },
        { field: "median_household_income", value: null, evidence: null, reason: "The report does not state household income." },
      ],
    },
  },
];

export interface FixtureProviderOptions {
  /** Simulated latency; honours the abort signal. */
  delayMs?: number;
  /** Replace the canned output, e.g. to fabricate evidence in tests. */
  respond?: (request: LlmRequest) => unknown;
}

export class FixtureProvider implements LlmProvider {
  readonly id = "fixture" as const;
  constructor(private readonly options: FixtureProviderOptions = {}) {}

  async complete(request: LlmRequest): Promise<LlmResponse> {
    if (this.options.delayMs) await sleep(this.options.delayMs, request.signal);
    const output =
      this.options.respond?.(request) ??
      FIXTURE_RESPONSES.find((r) => request.user.includes(r.marker))?.output;
    if (output === undefined) {
      throw new LlmError("fixture provider has no canned response for this document", false);
    }
    return { output, raw: { provider: "fixture", output } };
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new LlmError("aborted", true));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new LlmError("aborted", true));
      },
      { once: true },
    );
  });
}
