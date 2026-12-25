import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as workflow from "../../../src/ai/discovery-workflow";
import type { ToolUsage } from "../../../src/contracts/chat";
import { testDatabaseUrl } from "../database";
import { resetSignupWindow } from "../recommend/support";
import { scenarioServer } from "./http";

vi.mock("../../../src/ai/discovery-workflow", async (original) => {
  const actual = await original<typeof import("../../../src/ai/discovery-workflow")>();
  return { ...actual, proposeIntent: vi.fn(actual.proposeIntent) };
});
const modelCalls = vi.mocked(workflow.proposeIntent);

// LIVE provider check (P07.7 final verification), never part of the normal suite: it runs only with
// TWIGGY_LIVE_LLM=1 and real server-side keys, sends synthetic requests only, and prints aggregate
// provider, model, outcome and latency per turn without any prompt text. Not a benchmark.
const live = process.env.TWIGGY_LIVE_LLM === "1" && Boolean(testDatabaseUrl && process.env.GOOGLE_GENERATIVE_AI_API_KEY);
type Row = { journey: string; turn: number; path: "deterministic" | "model"; models: ToolUsage["models"]; ms: number; ok: boolean; reply: string };
const rows: Row[] = [];
const realFetch = globalThis.fetch;
let failGemini = false;

describe.skipIf(!live)("LIVE Gemini primary and Groq fallback through the real workflow", { timeout: 300_000 }, () => {
  let http: Awaited<ReturnType<typeof scenarioServer>>;
  beforeAll(async () => {
    http = await scenarioServer();
    // Only to force a genuine Gemini server error for the fallback check; every other request is real.
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (failGemini && url.includes("generativelanguage.googleapis.com")) {
        return Promise.resolve(new Response(JSON.stringify({ error: { code: 503, message: "forced", status: "UNAVAILABLE" } }), { status: 503, headers: { "Content-Type": "application/json" } }));
      }
      return realFetch(input, init);
    });
  });
  beforeEach(async () => {
    await resetSignupWindow();
    failGemini = false;
    vi.stubEnv("ENABLE_HINGLISH", "1");
    vi.stubEnv("LLM_PROVIDER", "google");
    vi.stubEnv("LLM_MODEL", "gemini-3.5-flash-lite");
    vi.stubEnv("LLM_FALLBACK_PROVIDER", "groq");
    vi.stubEnv("LLM_FALLBACK_MODEL", "openai/gpt-oss-120b");
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await resetSignupWindow();
    await http?.close();
    console.log("\nLIVE turns (journey, turn, path, provider/model/outcome/latency, turn ms, ok):");
    for (const row of rows) {
      console.log([row.journey, row.turn, row.path, row.models.map((m) => `${m.provider}/${m.model}/${m.outcome}/${m.latency_ms}ms`).join(" → ") || "-", row.ms + "ms", row.ok].join(" | "));
      // Synthetic requests only; the reply is catalogue text, shown to review the outcome.
      if (process.env.TWIGGY_LIVE_REPLIES === "1") console.log("   ↳ " + row.reply.slice(0, 220));
    }
    const model = rows.flatMap((row) => row.models.filter((m) => m.outcome === "ok"));
    const byProvider = (name: string) => model.filter((m) => m.provider === name).map((m) => m.latency_ms).sort((a, b) => a - b);
    for (const name of ["google", "groq"]) {
      const values = byProvider(name);
      if (values.length) console.log(`${name}: ${values.length} ok, median ${values[Math.floor(values.length / 2)]} ms, max ${values.at(-1)} ms`);
    }
  });

  async function journey(name: string, turns: { text: string | (() => string); model: boolean; check?: (turn: Awaited<ReturnType<Awaited<ReturnType<typeof http.web>>["send"]>>) => void | Promise<void> }[], city = "Bengaluru") {
    const owner = await http.web({ city, diet: "veg", allergens: [] });
    for (const [index, turn] of turns.entries()) {
      const before = modelCalls.mock.calls.length;
      const started = Date.now();
      const result = await owner.send(typeof turn.text === "function" ? turn.text() : turn.text);
      const used = modelCalls.mock.calls.slice(before);
      const models = used.flatMap((call) => (call[2] as ToolUsage).models);
      const ok = result.last.status === "complete" && !result.last.result?.error;
      rows.push({ journey: name, turn: index + 1, path: used.length ? "model" : "deterministic", models, ms: Date.now() - started, ok, reply: result.last.assistant_text ?? "" });
      expect(used.length > 0, `${name} turn ${index + 1} model use`).toBe(turn.model);
      await turn.check?.(result);
    }
    return owner;
  }

  it("connects to Gemini 3.5 Flash-Lite with a neutral request", async () => {
    const usage: ToolUsage = { models: [] };
    const proposal = await workflow.proposeIntent("Show dosa options", AbortSignal.timeout(20_000), usage);
    expect(usage.models[0]).toMatchObject({ provider: "google", model: "gemini-3.5-flash-lite", outcome: "ok" });
    expect(proposal?.action).toBe("search");
  });

  it("English: complex requests reach Gemini, plain commands stay deterministic", async () => {
    let price = 0;
    await journey("en", [
      { text: "I'd like something light for dinner that isn't too spicy, and please nothing with paneer", model: true, check: (t) => expect(t.last.result?.offers.length).toBeGreaterThan(0) },
      { text: "show me dosa", model: false, check: (t) => { price = t.last.result!.offers[1].best.price; } },
      { text: "add the 2nd one", model: false, check: (t) => expect(t.last.result?.cart?.items).toHaveLength(1) },
      { text: () => `could you make it two, as long as I don't end up paying more than ${price * 2 - 1} altogether`, model: true,
        check: (t) => { expect(t.last.result?.cart?.items[0]?.quantity ?? 1).toBe(1); expect(t.state.hard.max_total).toBeUndefined(); } },
      { text: () => `fine, bump it to two provided the bill stays at or below ${price * 2}`, model: true,
        check: (t) => { expect(t.last.result?.cart?.items[0]?.quantity ?? 1).toBe(2); expect(t.state.hard.max_total).toBeUndefined(); } },
      { text: "make it 3", model: false, check: (t) => expect(t.last.result?.cart?.items[0].quantity).toBe(3) },
    ]);
  });

  it("Hinglish and mixed language: complex requests reach Gemini, commands stay deterministic", async () => {
    let price = 0;
    await journey("hi", [
      { text: "raat ke liye kuch halka sa chahiye, zyada teekha nahi aur paneer bhi nahi", model: true, check: (t) => { expect(t.state.locale).toBe("hi-Latn"); expect(t.last.result?.offers.length).toBeGreaterThan(0); } },
      { text: "dosa dikhao", model: false, check: (t) => { price = t.last.result!.offers[1].best.price; } },
      { text: "doosra wala add karo", model: false, check: (t) => expect(t.last.result?.cart?.items).toHaveLength(1) },
      { text: () => `agar total ${price * 3} se upar na jaye to teen kar do`, model: true,
        check: (t) => { expect(t.last.result?.cart?.items[0]?.quantity).toBe(3); expect(t.state.hard.max_total).toBeUndefined(); } },
      { text: "Do kar do", model: false, check: (t) => expect(t.last.result?.cart?.items[0].quantity).toBe(2) },
      { text: "Cart dikhao", model: false },
      { text: "mujhe kuch spicy chahiye but under 300, and no egg please", model: true, check: (t) => expect(t.state.hard.max_total).toBe(299) },
    ]);
  });

  it("falls back to Groq once after a real Gemini server error, and keeps a condition whole when both fail", async () => {
    failGemini = true;
    await journey("fallback", [
      { text: "something warm and filling but not heavy for lunch", model: true, check: () => {
        const models = (modelCalls.mock.calls.at(-1)![2] as ToolUsage).models;
        expect(models.map((m) => [m.provider, m.outcome])).toEqual([["google", "http_error"], ["groq", models[1].outcome]]);
      } },
    ]);
    vi.stubEnv("LLM_FALLBACK_PROVIDER", "");
    await journey("outage", [
      { text: "show me dosa", model: false },
      { text: "add the 1st one", model: false },
      { text: "make it two as long as I stay under 400", model: true, check: (t) => {
        expect(t.last.result?.error?.code).toBe("PROVIDER_UNAVAILABLE");
        expect(t.state.hard.max_total).toBeUndefined();
      } },
    ]);
  });
});
