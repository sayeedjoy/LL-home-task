export const LLM_PROVIDERS = ["anthropic", "openrouter", "fixture"] as const;
export type LlmProviderId = (typeof LLM_PROVIDERS)[number];

export interface LlmRequest {
  model: string;
  system: string;
  user: string;
  schema: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface LlmResponse {
  /** Structured output as returned by the model (validated later by parseLlmOutput). */
  output: unknown;
  /** Full raw provider response, persisted on the attempt for debugging. */
  raw: unknown;
}

/** A provider failure. `raw` is whatever the provider returned, so it can still be stored. */
export class LlmError extends Error {
  override name = "LlmError";
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly raw: unknown = null,
  ) {
    super(message);
  }
}

export interface LlmProvider {
  readonly id: LlmProviderId;
  complete(request: LlmRequest): Promise<LlmResponse>;
}
