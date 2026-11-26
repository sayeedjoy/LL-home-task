import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  createDocument,
  createVersion,
  documentExists,
  getDocumentDetail,
  listDocuments,
  retryCurrentVersion,
} from "@app/database";
import { isDocumentType, modelChoiceSchema, type VersionInProgressError } from "@app/shared";
import { apiError, MAX_PDF_BYTES, type AppDeps } from "../app.js";

interface UploadForm {
  fields: Record<string, string>;
  file: Buffer | null;
  filename: string | null;
}

/** Read a multipart upload into memory (PDFs are capped at 10 MB). */
async function readUpload(request: FastifyRequest, reply: FastifyReply): Promise<UploadForm | null> {
  if (!request.isMultipart()) {
    void reply.status(400).send(apiError("BAD_REQUEST", "expected multipart/form-data"));
    return null;
  }
  const form: UploadForm = { fields: {}, file: null, filename: null };
  for await (const part of request.parts()) {
    if (part.type === "file") {
      const buffer = await part.toBuffer();
      if (part.file.truncated) {
        void reply.status(413).send(apiError("FILE_TOO_LARGE", `PDF must be at most ${MAX_PDF_BYTES} bytes`));
        return null;
      }
      form.file = buffer;
      form.filename = part.filename;
    } else if (typeof part.value === "string") {
      form.fields[part.fieldname] = part.value;
    }
  }
  if (!form.file || form.file.length === 0) {
    void reply.status(400).send(apiError("FILE_REQUIRED", 'a PDF file is required in the "file" field'));
    return null;
  }
  if (form.file.subarray(0, 5).toString("latin1") !== "%PDF-") {
    void reply.status(400).send(apiError("NOT_A_PDF", "the uploaded file is not a PDF"));
    return null;
  }
  return form;
}

export async function documentRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;

  async function resolveModel(reply: FastifyReply, raw: unknown) {
    const parsed = modelChoiceSchema.safeParse(raw);
    if (!parsed.success) {
      void reply.status(400).send(apiError("BAD_REQUEST", parsed.error.message));
      return null;
    }
    const result = await deps.validateModel(parsed.data);
    if (!result.ok) {
      void reply.status(400).send(apiError("MODEL_UNAVAILABLE", result.message));
      return null;
    }
    return result;
  }

  app.get("/documents", async () => listDocuments(db));

  app.post("/documents", async (request, reply) => {
    const form = await readUpload(request, reply);
    if (!form) return reply;
    const type = form.fields.type;
    if (!isDocumentType(type)) {
      return reply.status(400).send(apiError("BAD_REQUEST", 'type must be one of "invoice", "lease", "market_report"'));
    }
    const model = await resolveModel(reply, { provider: form.fields.provider, model: form.fields.model });
    if (!model) return reply;
    const title = form.fields.title?.trim() || form.filename?.replace(/\.pdf$/i, "") || "Untitled document";
    const { documentId } = await createDocument(db, {
      type,
      title,
      pdf: form.file!,
      llmProvider: model.provider,
      llmModel: model.model,
    });
    return reply.status(202).send(await getDocumentDetail(db, documentId));
  });

  app.post<{ Params: { id: string } }>("/documents/:id/versions", async (request, reply) => {
    if (!(await documentExists(db, request.params.id))) {
      return reply.status(404).send(apiError("NOT_FOUND", "document not found"));
    }
    const form = await readUpload(request, reply);
    if (!form) return reply;
    const model = await resolveModel(reply, { provider: form.fields.provider, model: form.fields.model });
    if (!model) return reply;
    const result = await createVersion(db, request.params.id, {
      pdf: form.file!,
      llmProvider: model.provider,
      llmModel: model.model,
    });
    if (!result.ok && result.error === "NOT_FOUND") {
      return reply.status(404).send(apiError("NOT_FOUND", "document not found"));
    }
    if (!result.ok) {
      const body: VersionInProgressError = {
        error: "VERSION_IN_PROGRESS",
        message: `Version ${result.currentVersion} is still ${result.status}. Upload the new version once it has finished.`,
        details: { currentVersion: result.currentVersion, status: result.status },
      };
      return reply.status(409).send(body);
    }
    return reply.status(202).send(await getDocumentDetail(db, request.params.id));
  });

  app.get<{ Params: { id: string } }>("/documents/:id", async (request, reply) => {
    const detail = await getDocumentDetail(db, request.params.id);
    return detail ?? reply.status(404).send(apiError("NOT_FOUND", "document not found"));
  });

  app.get<{ Params: { id: string; version: string } }>(
    "/documents/:id/versions/:version",
    async (request, reply) => {
      const version = Number(request.params.version);
      if (!Number.isInteger(version) || version < 1) {
        return reply.status(400).send(apiError("BAD_REQUEST", "version must be a positive integer"));
      }
      const detail = await getDocumentDetail(db, request.params.id, version);
      return detail ?? reply.status(404).send(apiError("NOT_FOUND", "document or version not found"));
    },
  );

  app.get<{ Params: { id: string } }>("/documents/:id/progress", async (request, reply) => {
    const detail = await getDocumentDetail(db, request.params.id);
    if (!detail) return reply.status(404).send(apiError("NOT_FOUND", "document not found"));
    return { documentId: detail.id, version: detail.currentVersion.version, status: detail.currentVersion.status, ...detail.progress };
  });

  app.post<{ Params: { id: string } }>("/documents/:id/retry", async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const wantsModel = body.provider !== undefined || body.model !== undefined;
    const model = wantsModel ? await resolveModel(reply, body) : null;
    if (wantsModel && !model) return reply;
    const result = await retryCurrentVersion(
      db,
      request.params.id,
      model ? { llmProvider: model.provider, llmModel: model.model } : {},
    );
    if (!result.ok && result.error === "NOT_FOUND") {
      return reply.status(404).send(apiError("NOT_FOUND", "document not found"));
    }
    if (!result.ok) {
      return reply
        .status(409)
        .send(apiError("NOT_RETRYABLE", `only a failed extraction can be retried (current status: ${result.status})`));
    }
    return reply.status(202).send(await getDocumentDetail(db, request.params.id));
  });
}
