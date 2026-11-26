import { createHash, randomUUID } from "node:crypto";
import { desc, eq, max } from "drizzle-orm";
import { toExtractionStatus, type DocumentType, type ExtractionStatus } from "@app/shared";
import type { Executor } from "../client.js";
import { documentVersions, documents, extractionJobs } from "../schema.js";

export interface NewVersionInput {
  pdf: Buffer;
  llmProvider: string;
  llmModel: string;
}

export interface CreatedVersion {
  documentId: string;
  versionId: string;
  version: number;
  jobId: string;
}

export type CreateVersionResult =
  | { ok: true; created: CreatedVersion }
  | { ok: false; error: "NOT_FOUND" }
  | { ok: false; error: "VERSION_IN_PROGRESS"; currentVersion: number; status: ExtractionStatus };

/**
 * Create a document and its version 1 in one transaction. The extraction job row is the outbox:
 * it commits atomically with the document, and the worker's dispatcher enqueues it to Redis.
 * Nothing here touches Redis or the LLM, so the caller can respond immediately.
 *
 * With an explicit `id` that already exists (re-seeding), returns the existing document's state.
 */
export async function createDocument(
  db: Executor,
  input: NewVersionInput & { id?: string; type: DocumentType; title: string },
): Promise<{ created: boolean; documentId: string }> {
  const id = input.id ?? randomUUID();
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(documents)
      .values({ id, type: input.type, title: input.title })
      .onConflictDoNothing()
      .returning({ id: documents.id });
    if (inserted.length === 0) return { created: false, documentId: id };
    const result = await insertVersion(tx, id, input);
    if (!result.ok) throw new Error(`unexpected: ${result.error}`);
    return { created: true, documentId: id };
  });
}

/**
 * Add a new version. Policy: reject while the current version is queued or extracting, so review
 * inheritance always has a settled predecessor. Concurrent uploads serialise on the document row.
 */
export async function createVersion(
  db: Executor,
  documentId: string,
  input: NewVersionInput,
): Promise<CreateVersionResult> {
  return db.transaction((tx) => insertVersion(tx, documentId, input));
}

async function insertVersion(
  tx: Executor,
  documentId: string,
  input: NewVersionInput,
): Promise<CreateVersionResult> {
  const [doc] = await tx
    .select({ id: documents.id, currentVersionId: documents.currentVersionId })
    .from(documents)
    .where(eq(documents.id, documentId))
    .for("update");
  if (!doc) return { ok: false, error: "NOT_FOUND" };

  if (doc.currentVersionId) {
    const [current] = await tx
      .select({ version: documentVersions.version, status: extractionJobs.status })
      .from(documentVersions)
      .innerJoin(extractionJobs, eq(extractionJobs.documentVersionId, documentVersions.id))
      .where(eq(documentVersions.id, doc.currentVersionId));
    if (current && (current.status === "queued" || current.status === "running")) {
      return {
        ok: false,
        error: "VERSION_IN_PROGRESS",
        currentVersion: current.version,
        status: toExtractionStatus(current.status),
      };
    }
  }

  const [latest] = await tx
    .select({ n: max(documentVersions.version) })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, documentId));
  const version = (latest?.n ?? 0) + 1;

  const [row] = await tx
    .insert(documentVersions)
    .values({
      documentId,
      version,
      pdf: input.pdf,
      pdfSha256: createHash("sha256").update(input.pdf).digest("hex"),
    })
    .returning({ id: documentVersions.id });
  const [job] = await tx
    .insert(extractionJobs)
    .values({ documentVersionId: row!.id, llmProvider: input.llmProvider, llmModel: input.llmModel })
    .returning({ id: extractionJobs.id });
  await tx.update(documents).set({ currentVersionId: row!.id }).where(eq(documents.id, documentId));

  return { ok: true, created: { documentId, versionId: row!.id, version, jobId: job!.id } };
}

export async function documentExists(db: Executor, documentId: string): Promise<boolean> {
  const rows = await db.select({ id: documents.id }).from(documents).where(eq(documents.id, documentId));
  return rows.length > 0;
}

/** Versions of a document, newest first. */
export async function listVersions(db: Executor, documentId: string) {
  return db
    .select({
      id: documentVersions.id,
      version: documentVersions.version,
      createdAt: documentVersions.createdAt,
      status: extractionJobs.status,
    })
    .from(documentVersions)
    .innerJoin(extractionJobs, eq(extractionJobs.documentVersionId, documentVersions.id))
    .where(eq(documentVersions.documentId, documentId))
    .orderBy(desc(documentVersions.version));
}
