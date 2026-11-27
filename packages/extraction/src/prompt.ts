import type { DocumentType, FieldDefinition } from "@app/shared";

export interface ExtractionPrompt {
  system: string;
  user: string;
  /** JSON Schema for the structured output. Strict-mode compatible (all keys required, no extras). */
  schema: Record<string, unknown>;
  fields: string[];
}

const TYPE_FORMAT: Record<FieldDefinition["type"], string> = {
  string: "text exactly as written",
  date: "ISO date YYYY-MM-DD",
  money: 'decimal number without currency symbol or thousands separators, e.g. "2350.00"',
  number: 'plain number, e.g. "24"',
  percent: 'percentage points without the % sign, e.g. "4.2" for 4.2%',
};

const SYSTEM = `You extract structured fields from a business document for a human reviewer.

Rules:
- For every requested field return: value, evidence, reason.
- evidence MUST be copied character-for-character from the document text: one contiguous passage, ideally the label and the value (e.g. "Due Date: 2025-10-14"). Preserve any spaces, line breaks, and punctuation within the quote. Do not paraphrase, reorder, correct typos, or join separate passages. It will be machine-checked against the text; a non-verbatim quote is discarded.
- value must be stated by that evidence. Never compute, infer, convert units, or guess.
- Use the document's current/primary figure, not comparisons (prior periods, other unit types, superseded amounts).
- If the document does not state the field, return value null, evidence null, and a short reason.
- reason is null when a value is found.`;

export function buildPrompt(type: DocumentType, fields: readonly FieldDefinition[], documentText: string): ExtractionPrompt {
  const fieldList = fields.map((f) => `- ${f.field} (${f.type}): ${TYPE_FORMAT[f.type]}`).join("\n");
  const user = `Document type: ${type}

Fields to extract:
${fieldList}

Document text:
<document>
${documentText}
</document>`;
  return { system: SYSTEM, user, schema: outputSchema(fields), fields: fields.map((f) => f.field) };
}

const nullableString = { anyOf: [{ type: "string" }, { type: "null" }] };

function outputSchema(fields: readonly FieldDefinition[]): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["fields"],
    properties: {
      fields: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["field", "value", "evidence", "reason"],
          properties: {
            field: { type: "string", enum: fields.map((f) => f.field) },
            value: nullableString,
            evidence: nullableString,
            reason: nullableString,
          },
        },
      },
    },
  };
}
