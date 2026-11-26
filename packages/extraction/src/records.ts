import { z } from "zod";
import type { FieldDefinition, FieldType, GapReason, ValueWarning } from "@app/shared";
import { checkEvidence } from "./evidence.js";
import { deriveValue } from "./derive.js";
import { normalize } from "./normalize.js";

export const llmOutputSchema = z.object({
  fields: z.array(
    z.object({
      field: z.string(),
      value: z.union([z.string(), z.number()]).nullable(),
      evidence: z.string().nullable(),
      reason: z.string().nullable().optional(),
    }),
  ),
});
export type LlmOutput = z.infer<typeof llmOutputSchema>;

/** One persisted row per expected field. Either a value backed by verified evidence, or a gap. */
export interface ExtractedRecord {
  fieldKey: string;
  fieldType: FieldType;
  valueRaw: string | null;
  valueNormalized: string | null;
  /** Normalized evidence: a substring of the version's normalized text (non-gaps only). */
  evidence: string | null;
  gapReason: GapReason | null;
  gapDetail: string | null;
  warnings: ValueWarning[];
}

export type ParseOutputResult = { ok: true; output: LlmOutput } | { ok: false; error: string };

export function parseLlmOutput(raw: unknown): ParseOutputResult {
  const parsed = llmOutputSchema.safeParse(raw);
  return parsed.success
    ? { ok: true, output: parsed.data }
    : { ok: false, error: `LLM response did not match the output schema: ${parsed.error.message}` };
}

const GAP_DETAIL: Record<GapReason, string> = {
  NOT_FOUND: "The model reported this field is not stated in the document.",
  MISSING_FROM_RESPONSE: "The model did not return this field.",
  EMPTY_EVIDENCE: "The model returned a value without a supporting quote.",
  EVIDENCE_NOT_IN_TEXT: "The quoted evidence does not appear verbatim in this version's text.",
  TYPE_INVALID: "The returned value is not a valid value of this field's type.",
  VALUE_EVIDENCE_MISMATCH: "The quoted evidence does not state the returned value.",
};

/**
 * Validate the model's output against this version's text. Iterates the expected fields, not the
 * model's output, so every field yields exactly one record and nothing the model invents is kept.
 */
export function toRecords(
  fields: readonly FieldDefinition[],
  output: LlmOutput,
  normalizedText: string,
): ExtractedRecord[] {
  return fields.map((def) => {
    const item = output.fields.find((f) => f.field === def.field);
    const gap = (reason: GapReason, modelReason?: string | null): ExtractedRecord => ({
      fieldKey: def.field,
      fieldType: def.type,
      valueRaw: null,
      valueNormalized: null,
      evidence: null,
      gapReason: reason,
      gapDetail: modelReason ? `${GAP_DETAIL[reason]} Model: "${modelReason}"` : GAP_DETAIL[reason],
      warnings: [],
    });

    if (!item) return gap("MISSING_FROM_RESPONSE");
    if (item.value === null || (typeof item.value === "string" && item.value.trim() === "")) {
      return gap("NOT_FOUND", item.reason);
    }
    const evidence = checkEvidence(normalizedText, item.evidence);
    if (!evidence.ok) return gap(evidence.reason);
    const derived = deriveValue(def.type, item.value, item.evidence ?? "");
    if (!derived.ok) return gap(derived.reason);

    return {
      fieldKey: def.field,
      fieldType: def.type,
      valueRaw: String(item.value),
      valueNormalized: derived.normalized,
      evidence: normalize(item.evidence ?? ""),
      gapReason: null,
      gapDetail: null,
      warnings: evidence.matches > 1 ? ["AMBIGUOUS_EVIDENCE"] : [],
    };
  });
}
