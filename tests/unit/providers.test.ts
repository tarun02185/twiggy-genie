import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolUsage } from "../../src/contracts/chat";
import { proposeIntent } from "../../src/ai/discovery-workflow";
import { discoveryProviders } from "../../src/ai/providers";

// The real @ai-sdk/google adapter against a local stand-in for the Gemini HTTP API. This checks
// the wire format, error classification and fallback boundary. It is a fixture, not a live
// Gemini test: live access is verified separately with the provider smoke script.

type Call = { url: string; body: Record<string, unknown> };
const calls: Call[] = [];

function gemini(respond: (body: Record<string, unknown>) => Response) {
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("generativelanguage.googleapis.com")) throw new Error("Unexpected request to " + url);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ url, body });
    return respond(body);
  }));
}
const sse = (chunks: unknown[]) => new Response(chunks.map((chunk) => "data: " + JSON.stringify(chunk) + "\n\n").join(""), {
  status: 200, headers: { "Content-Type": "text/event-stream" },
});
const functionCall = (args: Record<string, unknown>) => sse([{
  candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "propose_intent", args } }] }, finishReason: "STOP", index: 0 }],
  usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 18, totalTokenCount: 138 },
}]);
const failure = (status: number) => new Response(JSON.stringify({ error: { code: status, message: "synthetic", status: "UNAVAILABLE" } }), {
  status, headers: { "Content-Type": "application/json" },
});

describe("Gemini primary with one Groq-style fallback", () => {
  beforeEach(() => {
    calls.length = 0;
    vi.stubEnv("LLM_PROVIDER", "google");
    vi.stubEnv("LLM_MODEL", "");
    vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "test-key-not-real");
    // The fixture stands in for the fallback so no external service is contacted.
    vi.stubEnv("LLM_FALLBACK_PROVIDER", "fixture");
    vi.stubEnv("LLM_FALLBACK_MODEL", "fixture-discovery");
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("defaults to Gemini 3.5 Flash-Lite with Groq GPT-OSS 120B as the fallback", () => {
    vi.stubEnv("LLM_PROVIDER", undefined as never);
    vi.stubEnv("LLM_FALLBACK_PROVIDER", undefined as never);
    vi.stubEnv("LLM_FALLBACK_MODEL", undefined as never);
    expect(discoveryProviders().map((entry) => [entry.name, entry.modelId])).toEqual([["google", "gemini-3.5-flash-lite"], ["groq", "openai/gpt-oss-120b"]]);
    vi.stubEnv("LLM_FALLBACK_PROVIDER", "");
    expect(discoveryProviders()).toHaveLength(1);
  });

  it("reads one function call, sends the minimized message only, and records usage", async () => {
    gemini(() => functionCall({ action: "set", quantity: 2, hard: {}, soft: {}, unresolved: [] }));
    const usage: ToolUsage = { models: [] };
    const plan = await proposeIntent("Mera naam Asha hai, 9876543210, nuts se allergy hai. Do kar do", new AbortController().signal, usage);
    expect(plan).toEqual({ action: "set", quantity: 2, hard: {}, soft: {}, unresolved: [] });
    expect(usage.models).toEqual([expect.objectContaining({ provider: "google", model: "gemini-3.5-flash-lite", outcome: "ok", input_tokens: 120, output_tokens: 18 })]);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("models/gemini-3.5-flash-lite:streamGenerateContent");
    const sent = JSON.stringify(calls[0].body);
    for (const secret of ["Asha", "9876543210", "nuts se allergy"]) expect(sent).not.toContain(secret);
    expect(sent).toContain("Do kar do");
    expect(sent).toContain("propose_intent");
    // One user message: no history, profile, cart or recommendation metadata.
    expect((calls[0].body.contents as unknown[]).length).toBe(1);
  });

  it.each([503, 500, 429])("falls back once after a transient HTTP %i, before any side effect", async (status) => {
    gemini(() => failure(status));
    const usage: ToolUsage = { models: [] };
    const plan = await proposeIntent("Show dosa options", new AbortController().signal, usage);
    expect(plan).toMatchObject({ action: "search", query: "dosa" });
    expect(usage.models.map((model) => [model.provider, model.outcome, model.http_status])).toEqual([["google", "http_error", status], ["fixture", "ok", undefined]]);
    expect(calls).toHaveLength(1);
  });

  it("does not fall back after a non-transient error or an invalid proposal", async () => {
    gemini(() => failure(400));
    const usage: ToolUsage = { models: [] };
    expect(await proposeIntent("Show dosa options", new AbortController().signal, usage)).toBeNull();
    expect(usage.models.map((model) => model.provider)).toEqual(["google"]);

    gemini(() => functionCall({ action: "place_order", hard: {}, soft: {}, unresolved: [] }));
    const invalid: ToolUsage = { models: [] };
    expect(await proposeIntent("Show dosa options", new AbortController().signal, invalid)).toBeNull();
    expect(invalid.models.map((model) => [model.provider, model.outcome])).toEqual([["google", "invalid_proposal"]]);
  });

  it("records a missing Gemini key as degraded and uses the fallback without calling Google", async () => {
    vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "");
    gemini(() => { throw new Error("Gemini must not be called without a key"); });
    const usage: ToolUsage = { models: [] };
    expect(await proposeIntent("Show dosa options", new AbortController().signal, usage)).toMatchObject({ action: "search" });
    expect(usage.models.map((model) => [model.provider, model.outcome])).toEqual([["google", "unconfigured"], ["fixture", "ok"]]);
    expect(calls).toHaveLength(0);
  });

  // Extra proposal properties made the live Groq fallback drop required fields (P07.7 smoke, 3/6
  // valid against 6/6 without them). Conditions and negation are checked in code on the original words.
  it("declares the same proposal properties as P07.6, with hard and soft still required", async () => {
    gemini(() => functionCall({ action: "search", query: "dosa", hard: {}, soft: {}, unresolved: [] }));
    await proposeIntent("Show dosa options", new AbortController().signal, { models: [] });
    const declared = JSON.stringify(calls[0].body.tools);
    for (const name of ["action", "target_id", "quantity", "query", "hard", "soft", "unresolved"]) expect(declared).toContain(`"${name}"`);
    expect(declared).not.toMatch(/"condition"|"negated"/);
  });
});
