import { isProviderConfigured } from "@app/shared";

export type ModelValidation =
  | { ok: true; provider: string; model: string }
  | { ok: false; message: string };

/** Validates a requested provider/model (filled with defaults when omitted). */
export type ModelValidator = (choice: { provider?: string; model?: string }) => Promise<ModelValidation>;

export const KNOWN_PROVIDERS = ["anthropic", "openrouter", "fixture"] as const;

/**
 * Basic validator: known provider with a configured key. Replaced by the models.dev-backed
 * catalog validator when it is available (see catalog.ts).
 */
export function basicModelValidator(
  defaults: { provider: string; model: string },
  env: Record<string, string | undefined>,
): ModelValidator {
  return async (choice) => {
    const provider = choice.provider ?? defaults.provider;
    const model = choice.model ?? (provider === defaults.provider ? defaults.model : undefined);
    if (!(KNOWN_PROVIDERS as readonly string[]).includes(provider)) {
      return { ok: false, message: `unknown provider "${provider}"` };
    }
    if (!model) return { ok: false, message: `a model is required for provider "${provider}"` };
    if (!isProviderConfigured(provider, env)) {
      return { ok: false, message: `provider "${provider}" has no API key configured` };
    }
    return { ok: true, provider, model };
  };
}
