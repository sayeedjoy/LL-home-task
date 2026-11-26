export const PROVIDER_KEY_ENV = {
  anthropic: "ANTHROPIC_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
} as const;

export interface DefaultModel {
  provider: string;
  model: string;
}

/**
 * Default provider/model from the environment. With no explicit LLM_PROVIDER, use Anthropic when
 * a key is present and the deterministic fixture provider otherwise, so `docker compose up` works
 * without credentials.
 */
export function resolveDefaultModel(env: Record<string, string | undefined>): DefaultModel {
  const provider =
    env.LLM_PROVIDER?.trim() || (env.ANTHROPIC_API_KEY?.trim() ? "anthropic" : "fixture");
  const fallbackModel: Record<string, string> = {
    anthropic: "claude-sonnet-5-5",
    openrouter: "anthropic/claude-sonnet-5.5",
    fixture: "fixture",
  };
  const model = env.LLM_MODEL?.trim() || fallbackModel[provider] || "fixture";
  return { provider, model };
}

export function isProviderConfigured(provider: string, env: Record<string, string | undefined>): boolean {
  if (provider === "fixture") return true;
  const key = PROVIDER_KEY_ENV[provider as keyof typeof PROVIDER_KEY_ENV];
  return Boolean(key && env[key]?.trim());
}
