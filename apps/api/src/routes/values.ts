import type { FastifyInstance } from "fastify";
import { addReview, findValue, getValueDto } from "@app/database";
import { reviewRequestSchema } from "@app/shared";
import { apiError, type AppDeps } from "../app.js";

/**
 * Reviews are annotations: the extracted value is never modified. Each review appends a row; the
 * latest one is the value's current state, and history stays queryable.
 */
export async function valueRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.post<{ Params: { id: string } }>("/values/:id/review", async (request, reply) => {
    const parsed = reviewRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send(apiError("BAD_REQUEST", parsed.error.issues.map((i) => i.message).join("; ")));
    }
    const value = await findValue(deps.db, request.params.id);
    if (!value) return reply.status(404).send(apiError("NOT_FOUND", "value not found"));
    const body = parsed.data;
    await addReview(deps.db, {
      valueId: value.id,
      kind: body.action === "approve" ? "approved" : "corrected",
      ...(body.action === "correct" ? { correctedValue: body.value } : {}),
      ...(body.note ? { note: body.note } : {}),
    });
    return getValueDto(deps.db, value.id);
  });
}
