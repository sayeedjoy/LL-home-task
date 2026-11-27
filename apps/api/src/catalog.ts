import {
  isProviderConfigured,
  logoUrl,
  PROVIDER_KEY_ENV,
  trimCatalog,
  type CatalogModel,
  type CatalogProvider,
  type ModelCatalog,
} from "@app/shared";
import type { ModelValidator } from "./models.js";
import snapshot from "./models-snapshot.json" with { type: "json" };

const MODELS_DEV_URL = "https://models.dev/api.json";
const TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5_000;

/** Built-in deterministic provider: always available, so the app works without any API key. */
const FIXTURE_PROVIDER = { id: "fixture", name: "Fixture (offline canned responses)" };
const FIXTURE_MODEL: CatalogModel = {
  provider: "fixture",
  id: "fixture",
  name: "Fixture responses",
  lab: "fixture",
  logoUrl: logoUrl("fixture"),
  costIn: 0,
  costOut: 0,
  context: null,
  releaseDate: null,
};

type Trimmed = ReturnType<typeof trimCatalog>;

function loadSnapshot(): Trimmed {
  return snapshot as Trimmed;
}

/**
 * models.dev catalog, fetched server-side (6.8 MB upstream, trimmed to ~80 KB) and cached in memory
 * for 6 h. Not durable and doesn't need to be: on any fetch failure the committed snapshot is used.
 */
export class ModelCatalogService {
  private cache: { at: number; data: Trimmed; source: "live" | "snapshot" } | null = null;
  private inflight: Promise<void> | null = null;

  constructor(
    private readonly options: {
      env: Record<string, string | undefined>;
      defaults: { provider: string; model: string };
      fetch?: typeof fetch;
      live?: boolean;
    },
  ) {}

  private async refresh(): Promise<void> {
    if (this.options.live === false) {
      this.cache = { at: Date.now(), data: loadSnapshot(), source: "snapshot" };
      return;
    }
    try {
      const res = await (this.options.fetch ?? fetch)(MODELS_DEV_URL, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`models.dev ${res.status}`);
      const data = trimCatalog(await res.json());
      if (data.models.length === 0) throw new Error("models.dev returned no usable models");
      this.cache = { at: Date.now(), data, source: "live" };
    } catch {
      // Retry the live source sooner than the full TTL.
      this.cache = { at: Date.now() - TTL_MS + 10 * 60 * 1000, data: loadSnapshot(), source: "snapshot" };
    }
  }

  private refreshIfStale(): Promise<void> | null {
    if (!this.cache || Date.now() - this.cache.at > TTL_MS) {
      this.inflight ??= this.refresh().finally(() => (this.inflight = null));
      return this.inflight;
    }
    return null;
  }

  private currentCatalog(): ModelCatalog {
    const { data, source } = this.cache ?? { data: loadSnapshot(), source: "snapshot" as const };
    const env = this.options.env;
    const providers: CatalogProvider[] = [
      ...data.providers.map((p) => ({
        id: p.id,
        name: p.name,
        configured: isProviderConfigured(p.id, env),
        logoUrl: logoUrl(p.id),
        keyEnv: PROVIDER_KEY_ENV[p.id as keyof typeof PROVIDER_KEY_ENV] ?? null,
      })),
      { ...FIXTURE_PROVIDER, configured: true, logoUrl: logoUrl("fixture"), keyEnv: null },
    ];
    return { providers, models: [...data.models, FIXTURE_MODEL], defaults: this.options.defaults, source };
  }

  async get(): Promise<ModelCatalog> {
    await this.refreshIfStale();
    return this.currentCatalog();
  }

  validator(): ModelValidator {
    return async (choice) => {
      const { defaults } = this.options;
      const provider = choice.provider ?? defaults.provider;
      const model = choice.model ?? (provider === defaults.provider ? defaults.model : undefined);
      if (!model) return { ok: false, message: `a model is required for provider "${provider}"` };
      const catalog = this.currentCatalog();
      void this.refreshIfStale();
      const p = catalog.providers.find((x) => x.id === provider);
      if (!p) return { ok: false, message: `unknown provider "${provider}"` };
      if (!p.configured) return { ok: false, message: `provider "${provider}" is not configured: set ${p.keyEnv}` };
      const isDefault = provider === defaults.provider && model === defaults.model;
      if (!isDefault && !catalog.models.some((m) => m.provider === provider && m.id === model)) {
        return { ok: false, message: `model "${model}" is not available for provider "${provider}"` };
      }
      return { ok: true, provider, model };
    };
  }
}
