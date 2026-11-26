import Anthropic from "@anthropic-ai/sdk";
import { LlmError, type LlmProvider, type LlmRequest, type LlmResponse } from "../provider.js";

/** Models that accept server-side refusal fallbacks (`fallbacks: "default"`). */
const FALLBACK_MODELS = new Set([
  "claude-sonnet-5-5",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-fable-5-1",
  "claude-fable-5-2",
]);
/** Models that accept `output_config.effort`. */
const EFFORT_MODEL = /^claude-(opus|sonnet|haiku|fable|mythos)-5|^claude-opus-4-[5-8]/;

/**
 * Anthropic Messages API with structured outputs (`output_config.format` = JSON Schema), so the
 * response is schema-valid JSON. No forced tool_choice (rejected by current models) and no
 * temperature (non-default sampling is rejected by current models). Extraction is a simple task,
 * so effort is "low" where supported.
 */
export class AnthropicProvider implements LlmProvider {
  readonly id = "anthropic" as const;
  private readonly client: Anthropic;

  constructor(options: { apiKey?: string; maxRetries?: number } = {}) {
    // The job system owns retries across attempts; keep the SDK's own retries to one.
    this.client = new Anthropic({ apiKey: options.apiKey, maxRetries: options.maxRetries ?? 1 });
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const fallback = FALLBACK_MODELS.has(request.model);
    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await this.client.beta.messages.create(
        {
          model: request.model,
          max_tokens: 4096,
          system: request.system,
          messages: [{ role: "user", content: request.user }],
          output_config: {
            format: { type: "json_schema", schema: request.schema },
            ...(EFFORT_MODEL.test(request.model) ? { effort: "low" as const } : {}),
          },
          ...(fallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
        },
        { signal: request.signal },
      );
    } catch (error) {
      throw toLlmError(error);
    }

    const raw = message as unknown;
    if (message.stop_reason === "refusal") {
      throw new LlmError(
        `model declined the request (${message.stop_details?.category ?? "no category"})`,
        false,
        raw,
      );
    }
    if (message.stop_reason === "max_tokens") {
      throw new LlmError("response truncated at max_tokens", true, raw);
    }
    const text = message.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    try {
      return { output: JSON.parse(text), raw };
    } catch {
      throw new LlmError("response was not valid JSON", true, raw);
    }
  }
}

/** Map SDK errors to retryable (transient) vs not (configuration / request problems). */
export function toLlmError(error: unknown): LlmError {
  if (error instanceof Anthropic.APIUserAbortError) return new LlmError("aborted", true);
  if (error instanceof Anthropic.AuthenticationError) {
    return new LlmError("Anthropic rejected the API key (401)", false, errorBody(error));
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return new LlmError(`permission denied (403): ${error.message}`, false, errorBody(error));
  }
  if (error instanceof Anthropic.NotFoundError) {
    return new LlmError(`model or endpoint not found (404): ${error.message}`, false, errorBody(error));
  }
  if (error instanceof Anthropic.BadRequestError) {
    return new LlmError(`bad request (400): ${error.message}`, false, errorBody(error));
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new LlmError("rate limited (429)", true, errorBody(error));
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new LlmError(`connection error: ${error.message}`, true);
  }
  if (error instanceof Anthropic.APIError) {
    // 5xx / 529 overloaded and anything else from the API: transient.
    return new LlmError(`API error ${error.status ?? ""}: ${error.message}`, true, errorBody(error));
  }
  return new LlmError((error as Error).message ?? String(error), true);
}

function errorBody(error: InstanceType<typeof Anthropic.APIError>): unknown {
  return { status: error.status ?? null, error: error.error ?? null };
}
