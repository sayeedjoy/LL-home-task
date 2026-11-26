import { LlmError, type LlmProvider, type LlmRequest, type LlmResponse } from "../provider.js";

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";

/**
 * OpenRouter (OpenAI-compatible chat completions) with strict JSON-Schema structured output.
 * `provider.require_parameters` routes only to upstreams that honour response_format, so the
 * schema is enforced rather than silently ignored.
 */
export class OpenRouterProvider implements LlmProvider {
  readonly id = "openrouter" as const;

  constructor(
    private readonly options: { apiKey: string; baseUrl?: string; fetch?: typeof fetch },
  ) {}

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const doFetch = this.options.fetch ?? fetch;
    let res: Response;
    try {
      res = await doFetch(`${this.options.baseUrl ?? DEFAULT_BASE_URL}/chat/completions`, {
        method: "POST",
        signal: request.signal ?? null,
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          "content-type": "application/json",
          "x-title": "Extraction Review",
        },
        body: JSON.stringify({
          model: request.model,
          max_tokens: 4096,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.user },
          ],
          response_format: {
            type: "json_schema",
            json_schema: { name: "extraction", strict: true, schema: request.schema },
          },
          provider: { require_parameters: true },
        }),
      });
    } catch (error) {
      if (request.signal?.aborted) throw new LlmError("aborted", true);
      throw new LlmError(`connection error: ${(error as Error).message}`, true);
    }

    const bodyText = await res.text();
    let body: unknown;
    try {
      body = JSON.parse(bodyText);
    } catch {
      body = { text: bodyText.slice(0, 2000) };
    }

    if (!res.ok) {
      const message = errorMessage(body) ?? res.statusText;
      // 408/429/5xx are transient; 400/401/402 (credits)/403/404 need a human.
      const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
      throw new LlmError(`OpenRouter ${res.status}: ${message}`, retryable, { status: res.status, body });
    }
    const inlineError = errorMessage(body);
    if (inlineError) throw new LlmError(`OpenRouter error: ${inlineError}`, true, body);

    const choice = (body as { choices?: { message?: { content?: unknown; refusal?: unknown }; finish_reason?: string }[] })
      .choices?.[0];
    if (choice?.message?.refusal) {
      throw new LlmError(`model refused: ${String(choice.message.refusal)}`, false, body);
    }
    if (choice?.finish_reason === "length") throw new LlmError("response truncated (length)", true, body);
    const content = choice?.message?.content;
    if (typeof content !== "string") throw new LlmError("response had no message content", true, body);
    try {
      return { output: JSON.parse(content), raw: body };
    } catch {
      throw new LlmError("response was not valid JSON", true, body);
    }
  }
}

function errorMessage(body: unknown): string | null {
  const err = (body as { error?: { message?: unknown } } | null)?.error;
  if (!err) return null;
  return typeof err.message === "string" ? err.message : JSON.stringify(err);
}
