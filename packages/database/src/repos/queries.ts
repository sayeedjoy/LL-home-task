import { asc, desc, eq, inArray } from "drizzle-orm";
import {
  toExtractionStatus,
  type DocumentDetail,
  type DocumentSummary,
  type FieldType,
  type Progress,
  type ReviewDto,
  type ValueDto,
  type ValueState,
  type VersionSummary,
} from "@app/shared";
import type { Executor } from "../client.js";
import { documentVersions, documents, extractedValues, extractionJobs, reviews } from "../schema.js";
import { latestReviews } from "./jobs.js";

type ReviewRow = typeof reviews.$inferSelect;
type ValueRow = typeof extractedValues.$inferSelect;

const toReviewDto = (r: ReviewRow): ReviewDto => ({
  id: r.id,
  kind: r.kind,
  correctedValue: r.correctedValue,
  note: r.note,
  origin: r.origin,
  carriedFromReviewId: r.carriedFromReviewId,
  createdAt: r.createdAt.toISOString(),
});

export function valueState(review: ReviewRow | null): ValueState {
  if (!review) return "pending";
  if (review.origin === "carried_over") return "carried_over";
  return review.kind;
}

export function computeProgress(values: { state: ValueState; gapReason: unknown }[]): Progress {
  const p: Progress = { total: values.length, pending: 0, approved: 0, corrected: 0, carriedOver: 0, gaps: 0 };
  for (const v of values) {
    if (v.gapReason) p.gaps++;
    if (v.state === "pending") p.pending++;
    else if (v.state === "approved") p.approved++;
    else if (v.state === "corrected") p.corrected++;
    else p.carriedOver++;
  }
  return p;
}

const versionColumns = {
  id: documentVersions.id,
  documentId: documentVersions.documentId,
  version: documentVersions.version,
  createdAt: documentVersions.createdAt,
  normalizedText: documentVersions.normalizedText,
  parsedText: documentVersions.parsedText,
  status: extractionJobs.status,
  lastError: extractionJobs.lastError,
  llmProvider: extractionJobs.llmProvider,
  llmModel: extractionJobs.llmModel,
};

type VersionRow = { id: string; version: number; createdAt: Date; status: VersionSummaryStatus; lastError: string | null; llmProvider: string; llmModel: string };
type VersionSummaryStatus = typeof extractionJobs.$inferSelect.status;

function toVersionSummary(v: VersionRow): VersionSummary {
  return {
    id: v.id,
    version: v.version,
    status: toExtractionStatus(v.status),
    lastError: v.lastError,
    retryable: v.status === "failed",
    llmProvider: v.llmProvider,
    llmModel: v.llmModel,
    createdAt: v.createdAt.toISOString(),
  };
}

/** Value DTOs for one version, with current review and the previous version's value + review. */
async function loadValues(db: Executor, versionIds: string[]): Promise<Map<string, ValueDto[]>> {
  const out = new Map<string, ValueDto[]>();
  if (versionIds.length === 0) return out;
  const rows = await db
    .select()
    .from(extractedValues)
    .where(inArray(extractedValues.documentVersionId, versionIds))
    .orderBy(asc(extractedValues.createdAt), asc(extractedValues.fieldKey));

  const prevIds = rows.map((r) => r.previousValueId).filter((id): id is string => id !== null);
  const prevRows: (ValueRow & { version: number })[] = prevIds.length
    ? (
        await db
          .select({ value: extractedValues, version: documentVersions.version })
          .from(extractedValues)
          .innerJoin(documentVersions, eq(documentVersions.id, extractedValues.documentVersionId))
          .where(inArray(extractedValues.id, prevIds))
      ).map((r) => ({ ...r.value, version: r.version }))
    : [];
  const prevById = new Map(prevRows.map((r) => [r.id, r]));
  const reviewsById = await latestReviews(db, [...rows.map((r) => r.id), ...prevIds]);

  for (const r of rows) {
    const review = reviewsById.get(r.id) ?? null;
    const prev = r.previousValueId ? prevById.get(r.previousValueId) : undefined;
    const prevReview = prev ? (reviewsById.get(prev.id) ?? null) : null;
    const dto: ValueDto = {
      id: r.id,
      fieldKey: r.fieldKey,
      fieldType: r.fieldType as FieldType,
      valueRaw: r.valueRaw,
      valueNormalized: r.valueNormalized,
      effectiveValue: review?.kind === "corrected" ? review.correctedValue : r.valueNormalized,
      evidence: r.evidence,
      gapReason: r.gapReason,
      gapDetail: r.gapDetail,
      warnings: r.warnings,
      state: valueState(review),
      review: review ? toReviewDto(review) : null,
      previous: prev
        ? {
            version: prev.version,
            valueNormalized: prev.valueNormalized,
            evidence: prev.evidence,
            gapReason: prev.gapReason,
            review: prevReview ? toReviewDto(prevReview) : null,
          }
        : null,
    };
    const list = out.get(r.documentVersionId) ?? [];
    list.push(dto);
    out.set(r.documentVersionId, list);
  }
  return out;
}

export async function listDocuments(db: Executor): Promise<DocumentSummary[]> {
  const rows = await db
    .select({ doc: documents, v: versionColumns })
    .from(documents)
    .innerJoin(documentVersions, eq(documentVersions.id, documents.currentVersionId))
    .innerJoin(extractionJobs, eq(extractionJobs.documentVersionId, documentVersions.id))
    .orderBy(desc(documents.createdAt), asc(documents.id));
  const values = await loadValues(
    db,
    rows.map((r) => r.v.id),
  );
  return rows.map(({ doc, v }) => ({
    id: doc.id,
    type: doc.type,
    title: doc.title,
    currentVersion: toVersionSummary(v),
    progress: computeProgress(values.get(v.id) ?? []),
  }));
}

/** A document with one version's full review view (current version unless `version` is given). */
export async function getDocumentDetail(
  db: Executor,
  documentId: string,
  version?: number,
): Promise<DocumentDetail | null> {
  const [doc] = await db.select().from(documents).where(eq(documents.id, documentId));
  if (!doc?.currentVersionId) return null;

  const versions = await db
    .select(versionColumns)
    .from(documentVersions)
    .innerJoin(extractionJobs, eq(extractionJobs.documentVersionId, documentVersions.id))
    .where(eq(documentVersions.documentId, documentId))
    .orderBy(desc(documentVersions.version));
  const current = versions.find((v) => v.id === doc.currentVersionId)!;
  const viewed = version === undefined ? current : versions.find((v) => v.version === version);
  if (!viewed) return null;

  const values = await loadValues(db, [...new Set([current.id, viewed.id])]);
  const viewedValues = values.get(viewed.id) ?? [];
  return {
    id: doc.id,
    type: doc.type,
    title: doc.title,
    currentVersion: toVersionSummary(current),
    progress: computeProgress(values.get(current.id) ?? []),
    version: { ...toVersionSummary(viewed), text: viewed.normalizedText, rawText: viewed.parsedText, values: viewedValues },
    versions: versions.map((v) => ({
      id: v.id,
      version: v.version,
      status: toExtractionStatus(v.status),
      createdAt: v.createdAt.toISOString(),
    })),
  };
}

/** The document a value belongs to (for review responses). */
export async function findValue(db: Executor, valueId: string) {
  const [row] = await db
    .select({ id: extractedValues.id, documentId: documentVersions.documentId, versionId: documentVersions.id })
    .from(extractedValues)
    .innerJoin(documentVersions, eq(documentVersions.id, extractedValues.documentVersionId))
    .where(eq(extractedValues.id, valueId));
  return row ?? null;
}

export async function addReview(
  db: Executor,
  input: { valueId: string; kind: "approved" | "corrected"; correctedValue?: string; note?: string },
): Promise<"added" | "not_found" | "historical"> {
  return db.transaction(async (tx) => {
    // Serialize reviews with version uploads so carry-over reads a settled history.
    const [value] = await tx
      .select({ versionId: extractedValues.documentVersionId, currentVersionId: documents.currentVersionId })
      .from(extractedValues)
      .innerJoin(documentVersions, eq(documentVersions.id, extractedValues.documentVersionId))
      .innerJoin(documents, eq(documents.id, documentVersions.documentId))
      .where(eq(extractedValues.id, input.valueId))
      .for("update", { of: documents });
    if (!value) return "not_found";
    if (value.versionId !== value.currentVersionId) return "historical";

    await tx.insert(reviews).values({
      valueId: input.valueId,
      kind: input.kind,
      correctedValue: input.kind === "corrected" ? (input.correctedValue ?? null) : null,
      note: input.note ?? null,
      origin: "human",
    });
    return "added";
  });
}

export async function getValueDto(db: Executor, valueId: string): Promise<ValueDto | null> {
  const value = await findValue(db, valueId);
  if (!value) return null;
  const values = await loadValues(db, [value.versionId]);
  return values.get(value.versionId)?.find((v) => v.id === valueId) ?? null;
}

