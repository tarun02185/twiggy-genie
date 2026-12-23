import { APICallError, isStepCount, streamText, tool } from "ai";
import { z } from "zod";
import { filtersSchema } from "../contracts/discovery";
import type { ToolUsage } from "../contracts/chat";
import { discoveryProviders } from "./providers";

const proposal = z.strictObject({
  action: z.enum(["search", "menu", "add", "set", "remove", "swap", "view", "preview", "track", "cancel_request", "clarify"]),
  query: z.string().trim().min(1).max(100).optional(),
  target_id: z.string().max(10).nullable().optional(),
  quantity: z.number().int().min(1).max(50).optional(),
  hard: filtersSchema.omit({ query: true }),
  soft: z.strictObject({ spice: z.literal("hot").optional(), light: z.boolean().optional(), cuisine: z.string().max(40).optional() }),
  unresolved: z.array(z.enum(["target", "quantity", "restriction", "preference"])).max(3),
});
export type Proposal = z.output<typeof proposal>;

const system = [
  "Interpret the latest food request with propose_intent. You can suggest a search or a cart action.",
  "Use a food or restaurant name from the request for query. Never invent an ID, a quantity, or consent.",
  "For 'order something' with restrictions use add. For vague requests use clarify.",
  "Interpret under N rupees as max_total N-1 and within N as N. Delivery is in minutes.",
  "Use soft spice hot for spicy preferences. Never infer missing facts. Mark ambiguous requirements unresolved.",
].join(" ");

export async function proposeIntent(text: string, signal: AbortSignal, usage: ToolUsage): Promise<Proposal | null> {
  for (const provider of discoveryProviders()) {
    signal.throwIfAborted();
    const timeout = AbortSignal.timeout(10_000);
    const started = Date.now();
    const attempt: ToolUsage["models"][number] = { provider: provider.name, model: provider.modelId, latency_ms: 0 };
    usage.models.push(attempt);
    try {
      const generation = streamText({
        model: await provider.adapter.build(provider.modelId), system, prompt: text,
        tools: { propose_intent: tool({ description: "Return a food request proposal for validation.", inputSchema: proposal }) },
        toolChoice: { type: "tool", toolName: "propose_intent" }, stopWhen: isStepCount(1),
        maxRetries: 0, maxOutputTokens: 420, abortSignal: AbortSignal.any([signal, timeout]),
        providerOptions: provider.name === "groq" ? { groq: { parallelToolCalls: false, reasoningEffort: "low" } } : undefined,
        onError: () => {},
      });
      const results: Proposal[] = [];
      for await (const part of generation.fullStream) {
        if (part.type === "error") throw part.error;
        if (part.type === "abort") throw signal.aborted ? signal.reason : timeout.reason;
        if (part.type === "tool-call") {
          if (part.toolName !== "propose_intent" || part.invalid) return null;
          results.push(proposal.parse(part.input));
        }
      }
      Object.assign(attempt, provider.adapter.usageMapper(await generation.totalUsage));
      return results.length === 1 ? results[0] : null;
    } catch (error) {
      signal.throwIfAborted();
      const transient = timeout.aborted || (error instanceof DOMException && error.name === "TimeoutError")
        || (APICallError.isInstance(error) && (error.statusCode === 429 || (error.statusCode ?? 0) >= 500));
      if (!transient) return null;
    } finally {
      attempt.latency_ms = Date.now() - started;
    }
  }
  return null;
}
