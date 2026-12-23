import { createGroq } from "@ai-sdk/groq";
import type { LanguageModel, LanguageModelUsage } from "ai";
import type { ToolUsage } from "../contracts/chat";

type ModelUsage = ToolUsage["models"][number];
type Provider = {
  allowedModels: readonly string[];
  supportsTools: boolean;
  supportsStreaming: boolean;
  build(modelId: string): LanguageModel | Promise<LanguageModel>;
  usageMapper(usage: LanguageModelUsage | undefined): Pick<ModelUsage, "input_tokens" | "output_tokens">;
};

const usageMapper = (usage: LanguageModelUsage | undefined) => ({
  input_tokens: usage?.inputTokens,
  output_tokens: usage?.outputTokens,
});

const providers: Record<ModelUsage["provider"], Provider> = {
  groq: {
    allowedModels: ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
    supportsTools: true,
    supportsStreaming: true,
    build: (id) => {
      const key = process.env.GROQ_API_KEY;
      if (!key || key.startsWith("REPLACE_")) throw new Error("Configure GROQ_API_KEY to enable discovery chat.");
      return createGroq({ apiKey: key })(id);
    },
    usageMapper,
  },
  fixture: {
    allowedModels: ["fixture-discovery", "fixture-timeout"],
    supportsTools: true,
    supportsStreaming: true,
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
                input: JSON.stringify(/\bcraving\b/i.test(text)
                  ? { action: "clarify", query: /\bdish\b/i.test(text) && query ? query + " comforting dish" : undefined, hard: {}, soft: {}, unresolved: ["preference"] }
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

function choose(name: string, modelId: string): { name: ModelUsage["provider"]; modelId: string; adapter: Provider } | null {
  if (name !== "groq" && name !== "fixture") return null;
  const fixtureAllowed = process.env.VERCEL !== "1" && (process.env.NODE_ENV === "test" ||
    (process.env.NODE_ENV === "development" && process.env.TWIGGY_E2E_FIXTURE === "1"));
  if (name === "fixture" && !fixtureAllowed) {
    return null;
  }
  const adapter = providers[name];
  if (!adapter.supportsTools || !adapter.supportsStreaming || !adapter.allowedModels.includes(modelId)) return null;
  return { name, modelId, adapter };
}

export function discoveryProviders() {
  const primary = choose(process.env.LLM_PROVIDER ?? "groq", process.env.LLM_MODEL ?? "openai/gpt-oss-120b");
  const fallback = choose(process.env.LLM_FALLBACK_PROVIDER ?? "", process.env.LLM_FALLBACK_MODEL ?? "");
  if (!primary) return [];
  return fallback && (fallback.name !== primary.name || fallback.modelId !== primary.modelId) ? [primary, fallback] : [primary];
}
