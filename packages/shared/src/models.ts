/** The model catalog served by GET /models (trimmed from https://models.dev/api.json). */

export interface CatalogModel {
  provider: string;
  id: string;
  name: string;
  /** Originating lab, for the logo: from canonical_model_id, else the id prefix, else provider. */
  lab: string;
  logoUrl: string;
  /** USD per million tokens. */
  costIn: number | null;
  costOut: number | null;
  context: number | null;
  releaseDate: string | null;
}

export interface CatalogProvider {
  id: string;
  name: string;
  configured: boolean;
  logoUrl: string;
  /** Env var that enables this provider (null for the built-in fixture provider). */
  keyEnv: string | null;
}

export interface ModelCatalog {
  providers: CatalogProvider[];
  models: CatalogModel[];
  defaults: { provider: string; model: string };
  source: "live" | "snapshot";
}

export const CATALOG_PROVIDERS = ["anthropic", "openrouter"] as const;
export const logoUrl = (id: string) => `https://models.dev/logos/${encodeURIComponent(id)}.svg`;

interface RawModel {
  id?: string;
  name?: string;
  tool_call?: boolean;
  structured_output?: boolean;
  status?: string;
  modalities?: { input?: string[] };
  cost?: { input?: number; output?: number };
  limit?: { context?: number };
  release_date?: string;
  canonical_model_id?: string;
}
type RawCatalog = Record<string, { name?: string; models?: Record<string, RawModel> }>;

/** Keep text-input, non-deprecated models that can produce structured output. */
export function trimCatalog(raw: unknown): { providers: { id: string; name: string }[]; models: CatalogModel[] } {
  const data = (raw ?? {}) as RawCatalog;
  const providers: { id: string; name: string }[] = [];
  const models: CatalogModel[] = [];
  for (const providerId of CATALOG_PROVIDERS) {
    const p = data[providerId];
    if (!p?.models) continue;
    providers.push({ id: providerId, name: p.name ?? providerId });
    for (const m of Object.values(p.models)) {
      if (!m.id) continue;
      if (!(m.structured_output || m.tool_call)) continue;
      if (m.status === "deprecated") continue;
      if (m.modalities?.input && !m.modalities.input.includes("text")) continue;
      const lab =
        m.canonical_model_id?.split("/")[0] ||
        (m.id.includes("/") ? m.id.replace(/^~/, "").split("/")[0]! : providerId);
      models.push({
        provider: providerId,
        id: m.id,
        name: m.name ?? m.id,
        lab,
        logoUrl: logoUrl(lab),
        costIn: m.cost?.input ?? null,
        costOut: m.cost?.output ?? null,
        context: m.limit?.context ?? null,
        releaseDate: m.release_date ?? null,
      });
    }
  }
  models.sort(
    (a, b) =>
      a.provider.localeCompare(b.provider) ||
      (b.releaseDate ?? "").localeCompare(a.releaseDate ?? "") ||
      a.name.localeCompare(b.name),
  );
  return { providers, models };
}
