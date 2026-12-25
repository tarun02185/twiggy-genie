import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import type { JSONValue, LanguageModel, LanguageModelUsage } from "ai";
import type { ToolUsage } from "../contracts/chat";

type ModelUsage = ToolUsage["models"][number];
type ProviderName = ModelUsage["provider"];
type Provider = {
  allowedModels: readonly string[];
  defaultModel: string;
  supportsTools: boolean;
  supportsStreaming: boolean;
  /** Whether the server holds the provider's credential. Checked before any request. */
  configured(): boolean;
  build(modelId: string): LanguageModel | Promise<LanguageModel>;
  usageMapper(usage: LanguageModelUsage | undefined): Pick<ModelUsage, "input_tokens" | "output_tokens">;
  /** Per-provider generation options: no parallel calls, minimal reasoning for a one-step proposal. */
  options?: Record<string, Record<string, JSONValue>>;
};

const usageMapper = (usage: LanguageModelUsage | undefined) => ({
  input_tokens: usage?.inputTokens,
  output_tokens: usage?.outputTokens,
});

/** A server-side key, or null when it is missing or still the example placeholder. */
function secret(name: string) {
  const value = process.env[name]?.trim();
  return value && !value.startsWith("REPLACE_") ? value : null;
}

const providers: Record<ProviderName, Provider> = {
  // Primary for English and Roman-script Hinglish (P07.7). Free-tier terms forbid personal data,
  // so callers send only minimized text (see minimize.ts).
  google: {
    allowedModels: ["gemini-3.5-flash-lite", "gemini-3.5-flash"],
    defaultModel: "gemini-3.5-flash-lite",
    supportsTools: true,
    supportsStreaming: true,
    configured: () => secret("GOOGLE_GENERATIVE_AI_API_KEY") !== null,
    build: (id) => {
      const key = secret("GOOGLE_GENERATIVE_AI_API_KEY");
      if (!key) throw new Error("Configure GOOGLE_GENERATIVE_AI_API_KEY to use Gemini.");
      return createGoogleGenerativeAI({ apiKey: key })(id);
    },
    usageMapper,
    options: { google: { thinkingConfig: { thinkingLevel: "minimal" } } },
  },
  groq: {
    allowedModels: ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
    defaultModel: "openai/gpt-oss-120b",
    supportsTools: true,
    supportsStreaming: true,
    configured: () => secret("GROQ_API_KEY") !== null,
    build: (id) => {
      const key = secret("GROQ_API_KEY");
      if (!key) throw new Error("Configure GROQ_API_KEY to enable discovery chat.");
      return createGroq({ apiKey: key })(id);
    },
    usageMapper,
    options: { groq: { parallelToolCalls: false, reasoningEffort: "low" } },
  },
  fixture: {
    allowedModels: ["fixture-discovery", "fixture-timeout"],
    defaultModel: "fixture-discovery",
    supportsTools: true,
    supportsStreaming: true,
    configured: () => true,
    async build(id) {
      const { MockLanguageModelV4 } = await import("ai/test");
      return new MockLanguageModelV4({
        provider: "fixture",
        modelId: id,
        doStream: async ({ prompt }) => {
          if (id === "fixture-timeout") throw new DOMException("Fixture timeout", "TimeoutError");
          const text = prompt.filter((message) => message.role === "user")
            .flatMap((message) => message.content.flatMap((part) => part.type === "text" ? [part.text] : []))
            .join(" ");
          const query = text.match(/\b(dosas?|biriyanis?|biryani|idli)\b/i)?.[0];
          return { stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              controller.enqueue({
                type: "tool-call", toolCallId: "fixture-plan", toolName: "propose_intent",
                // "craving" emulates a live proposal that names a food but still asks to clarify.
                // "fixture set" emulates a model that proposes a quantity edit, for guard tests.
                input: JSON.stringify(/\bcraving\b/i.test(text)
                  ? { action: "clarify", query: /\bdish\b/i.test(text) && query ? query + " comforting dish" : undefined, hard: {}, soft: {}, unresolved: ["preference"] }
                  : /\bfixture set\b/i.test(text) ? { action: "set", quantity: 2, hard: {}, soft: {}, unresolved: [] }
                    : { action: /^order\b/i.test(text) ? "add" : "search", query, hard: {}, soft: {}, unresolved: [] }),
              });
              controller.enqueue({
                type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" },
                usage: {
                  inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
                  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
                },
              });
              controller.close();
            },
          }) };
        },
      });
    },
    usageMapper: () => ({}),
  },
};

export type ProviderChoice = { name: ProviderName; modelId: string; adapter: Provider };

function choose(name: string, modelId: string | undefined): ProviderChoice | null {
  if (name !== "google" && name !== "groq" && name !== "fixture") return null;
  const fixtureAllowed = process.env.VERCEL !== "1" && (process.env.NODE_ENV === "test" ||
    (process.env.NODE_ENV === "development" && process.env.TWIGGY_E2E_FIXTURE === "1"));
  if (name === "fixture" && !fixtureAllowed) return null;
  const adapter = providers[name];
  const id = modelId || adapter.defaultModel;
  if (!adapter.supportsTools || !adapter.supportsStreaming || !adapter.allowedModels.includes(id)) return null;
  return { name, modelId: id, adapter };
}

/**
 * The interpreter chain: the primary, then at most one fallback that is used only after a
 * transient primary failure (or when the primary has no credential). Defaults follow the
 * P07.7 decision: Gemini 3.5 Flash-Lite, then Groq GPT-OSS 120B. An explicitly empty
 * LLM_FALLBACK_PROVIDER disables the fallback.
 */
export function discoveryProviders(): ProviderChoice[] {
  const primary = choose(process.env.LLM_PROVIDER ?? "google", process.env.LLM_MODEL);
  const fallback = choose(process.env.LLM_FALLBACK_PROVIDER ?? "groq", process.env.LLM_FALLBACK_MODEL);
  if (!primary) return [];
  return fallback && (fallback.name !== primary.name || fallback.modelId !== primary.modelId) ? [primary, fallback] : [primary];
}
