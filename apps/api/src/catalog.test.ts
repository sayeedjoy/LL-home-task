import { describe, expect, it } from "vitest";
import { trimCatalog } from "@app/shared";
import { ModelCatalogService } from "./catalog.js";

const raw = {
  anthropic: {
    name: "Anthropic",
    models: {
      "claude-sonnet-5-5": {
        id: "claude-sonnet-5-5",
        name: "Claude Sonnet 5.5",
        structured_output: true,
        tool_call: true,
        modalities: { input: ["text", "pdf"] },
        cost: { input: 2, output: 10 },
        limit: { context: 1_000_000 },
        release_date: "2026-10-01",
      },
      "claude-old": { id: "claude-old", name: "Old", tool_call: true, status: "deprecated" },
    },
  },
  openrouter: {
    name: "OpenRouter",
    models: {
      "anthropic/claude-sonnet-5.5": {
        id: "anthropic/claude-sonnet-5.5",
        name: "Claude Sonnet 5.5",
        structured_output: true,
        canonical_model_id: "anthropic/claude-sonnet-5-5",
      },
      "openai/gpt-x": { id: "openai/gpt-x", name: "GPT X", tool_call: true },
      "img/only": { id: "img/only", name: "Img", tool_call: true, modalities: { input: ["image"] } },
      "no/tools": { id: "no/tools", name: "No tools" },
    },
  },
  mistral: { models: { m: { id: "m", tool_call: true } } },
};

const okFetch = (async () => new Response(JSON.stringify(raw))) as unknown as typeof fetch;
const downFetch = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

describe("trimCatalog", () => {
  it("keeps anthropic + openrouter structured-output text models, maps labs for logos", () => {
    const { providers, models } = trimCatalog(raw);
    expect(providers.map((p) => p.id)).toEqual(["anthropic", "openrouter"]);
    expect(models.map((m) => m.id).sort()).toEqual(["anthropic/claude-sonnet-5.5", "claude-sonnet-5-5", "openai/gpt-x"]);
    const or = models.find((m) => m.id === "anthropic/claude-sonnet-5.5")!;
    expect(or).toMatchObject({ provider: "openrouter", lab: "anthropic", logoUrl: "https://models.dev/logos/anthropic.svg" });
    expect(models.find((m) => m.id === "openai/gpt-x")!.lab).toBe("openai");
    expect(models.find((m) => m.id === "claude-sonnet-5-5")).toMatchObject({ costIn: 2, costOut: 10, context: 1_000_000 });
  });
});

describe("ModelCatalogService", () => {
  const defaults = { provider: "anthropic", model: "claude-sonnet-5-5" };

  it("serves the live catalog and marks providers configured by env", async () => {
    const svc = new ModelCatalogService({ env: { ANTHROPIC_API_KEY: "k" }, defaults, fetch: okFetch });
    const cat = await svc.get();
    expect(cat.source).toBe("live");
    expect(cat.providers.map((p) => [p.id, p.configured])).toEqual([
      ["anthropic", true],
      ["openrouter", false],
      ["fixture", true],
    ]);
    expect(cat.providers.find((p) => p.id === "openrouter")!.keyEnv).toBe("OPENROUTER_API_KEY");
  });

  it("falls back to the committed snapshot when models.dev is unreachable", async () => {
    const cat = await new ModelCatalogService({ env: {}, defaults, fetch: downFetch }).get();
    expect(cat.source).toBe("snapshot");
    expect(cat.models.length).toBeGreaterThan(50);
    expect(cat.models.some((m) => m.provider === "anthropic" && m.id === "claude-sonnet-5-5")).toBe(true);
  });

  it("validates choices: unconfigured provider, unknown model, defaults", async () => {
    const validate = new ModelCatalogService({ env: { ANTHROPIC_API_KEY: "k" }, defaults, fetch: okFetch }).validator();
    expect(await validate({})).toEqual({ ok: true, provider: "anthropic", model: "claude-sonnet-5-5" });
    expect(await validate({ provider: "openrouter", model: "openai/gpt-x" })).toMatchObject({
      ok: false,
      message: expect.stringContaining("OPENROUTER_API_KEY"),
    });
    expect(await validate({ provider: "anthropic", model: "claude-nope" })).toMatchObject({ ok: false });
    expect(await validate({ provider: "fixture", model: "fixture" })).toMatchObject({ ok: true });
    expect(await validate({ provider: "acme", model: "x" })).toMatchObject({ ok: false });
  });

  it("validates uploads from the snapshot while a live catalog request is pending", async () => {
    const response = Promise.withResolvers<Response>();
    const svc = new ModelCatalogService({
      env: { ANTHROPIC_API_KEY: "k", OPENROUTER_API_KEY: "k" },
      defaults,
      fetch: () => response.promise,
    });
    const live = svc.get();
    const validate = svc.validator();
    try {
      const choices = await Promise.race([
        Promise.all([validate({}), validate({ provider: "openrouter", model: "anthropic/claude-sonnet-5.5" })]),
        new Promise((resolve) => setImmediate(() => resolve("waiting for the catalog"))),
      ]);
      expect(choices).toEqual([
        { ok: true, ...defaults },
        { ok: true, provider: "openrouter", model: "anthropic/claude-sonnet-5.5" },
      ]);
    } finally {
      response.resolve(new Response(JSON.stringify(raw)));
      await live;
    }
    expect(await validate({ provider: "openrouter", model: "openai/gpt-x" })).toMatchObject({ ok: true });
  });
});
