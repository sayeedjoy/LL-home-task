import { describe, expect, it } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { LlmError } from "../provider.js";
import { toLlmError } from "./anthropic.js";
import { OpenRouterProvider } from "./openrouter.js";

const request = { model: "anthropic/claude-sonnet-5.5", system: "s", user: "u", schema: { type: "object" } };

function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("OpenRouterProvider", () => {
  it("sends a strict json_schema request and parses the content", async () => {
    const { impl, calls } = fakeFetch(200, {
      choices: [{ message: { content: '{"fields":[]}' }, finish_reason: "stop" }],
    });
    const res = await new OpenRouterProvider({ apiKey: "k", fetch: impl }).complete(request);
    expect(res.output).toEqual({ fields: [] });
    const sent = JSON.parse(String(calls[0]!.init.body));
    expect(sent.response_format).toMatchObject({ type: "json_schema", json_schema: { strict: true } });
    expect(sent.provider).toEqual({ require_parameters: true });
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
  });

  it.each([
    [429, true],
    [503, true],
    [401, false],
    [402, false],
    [400, false],
  ])("HTTP %i → retryable=%s, raw body kept", async (status, retryable) => {
    const { impl } = fakeFetch(status, { error: { message: "nope" } });
    const err = await new OpenRouterProvider({ apiKey: "k", fetch: impl }).complete(request).catch((e) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err.retryable).toBe(retryable);
    expect(err.raw).toMatchObject({ status, body: { error: { message: "nope" } } });
  });

  it("non-JSON content is a retryable failure", async () => {
    const { impl } = fakeFetch(200, { choices: [{ message: { content: "sorry, here you go: {" } }] });
    const err = await new OpenRouterProvider({ apiKey: "k", fetch: impl }).complete(request).catch((e) => e);
    expect(err).toMatchObject({ retryable: true, message: "response was not valid JSON" });
  });
});

describe("Anthropic error mapping", () => {
  const headers = new Headers();
  it("auth and bad-request errors are not retryable; rate limits and 5xx are", () => {
    expect(toLlmError(new Anthropic.AuthenticationError(401, undefined, "bad key", headers)).retryable).toBe(false);
    expect(toLlmError(new Anthropic.BadRequestError(400, undefined, "bad", headers)).retryable).toBe(false);
    expect(toLlmError(new Anthropic.RateLimitError(429, undefined, "slow", headers)).retryable).toBe(true);
    expect(toLlmError(new Anthropic.InternalServerError(529, undefined, "overloaded", headers)).retryable).toBe(true);
    expect(toLlmError(new Anthropic.APIConnectionError({ message: "down" })).retryable).toBe(true);
  });
});
