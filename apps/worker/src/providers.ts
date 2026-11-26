import {
  AnthropicProvider,
  FixtureProvider,
  LlmError,
  OpenRouterProvider,
  type LlmProvider,
} from "@app/extraction";

export type ProviderFactory = (providerId: string) => LlmProvider;

/**
 * Resolve the provider recorded on a job. A missing key is a non-retryable failure: the document
 * becomes visibly `failed` with a message saying which variable to set, and can be retried later.
 */
export function envProviderFactory(env: Record<string, string | undefined> = process.env): ProviderFactory {
  const cache = new Map<string, LlmProvider>();
  return (providerId) => {
    const cached = cache.get(providerId);
    if (cached) return cached;
    let provider: LlmProvider;
    switch (providerId) {
      case "fixture":
        provider = new FixtureProvider({ delayMs: Number(env.FIXTURE_DELAY_MS ?? 0) });
        break;
      case "anthropic":
        if (!env.ANTHROPIC_API_KEY) throw new LlmError("ANTHROPIC_API_KEY is not set on the worker", false);
        provider = new AnthropicProvider({ apiKey: env.ANTHROPIC_API_KEY });
        break;
      case "openrouter":
        if (!env.OPENROUTER_API_KEY) throw new LlmError("OPENROUTER_API_KEY is not set on the worker", false);
        provider = new OpenRouterProvider({ apiKey: env.OPENROUTER_API_KEY });
        break;
      default:
        throw new LlmError(`unknown provider "${providerId}"`, false);
    }
    cache.set(providerId, provider);
    return provider;
  };
}
