import { APICallError, isStepCount, streamText, tool } from "ai";
import { z } from "zod";
import { filtersSchema } from "../contracts/discovery";
import type { ToolUsage } from "../contracts/chat";
import { minimizeForModel } from "./minimize";
import { discoveryProviders } from "./providers";

const proposal = z.strictObject({
  action: z.enum(["search", "menu", "add", "set", "remove", "swap", "view", "preview", "track", "cancel_request", "clarify"]),
  query: z.string().trim().min(1).max(100).optional(),
  target_id: z.string().max(10).nullable().optional(),
  quantity: z.number().int().min(1).max(50).optional(),
  hard: filtersSchema.omit({ query: true }),
  soft: z.strictObject({ spice: z.enum(["hot", "mild"]).optional(), light: z.boolean().optional(), cuisine: z.string().max(40).optional() }),
  unresolved: z.array(z.enum(["target", "quantity", "restriction", "preference"])).max(3),
});
export type Proposal = z.output<typeof proposal>;

// Providers sometimes encode an unspecified optional argument as JSON null.
// Accept that wire representation, then validate the compact application type.
function nullableFields(shape: z.ZodRawShape) {
  return z.strictObject(Object.fromEntries(Object.entries(shape).map(([key, value]) =>
    [key, z.nullable(value as z.ZodType).optional()])));
}
export const providerProposal = proposal.extend({
  quantity: proposal.shape.quantity.nullable(), query: proposal.shape.query.nullable(),
  hard: nullableFields(proposal.shape.hard.shape), soft: nullableFields(proposal.shape.soft.shape),
});

export function validateProposal(value: unknown): Proposal {
  const wire = providerProposal.parse(value);
  const present = (fields: Record<string, unknown>) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v != null));
  return proposal.parse({ ...present(wire), hard: present(wire.hard), soft: present(wire.soft) });
}

const system = [
  "Interpret the latest food request with propose_intent. You can suggest a search or a cart action.",
  "The request may be English or Roman-script Hinglish; read it as written, never translate it.",
  "Use a food or restaurant name from the request for query. Never invent an ID, a quantity, or consent.",
  "A named dish or restaurant is enough to search. Check availability with search. Omitted quantity means one for an order.",
  "For 'order something' with restrictions use add. For vague requests use clarify. A broad request with preferences is a search; mark target unresolved only for a specific dish you cannot identify.",
  "Not wanting a dish or ingredient today ('no paneer', 'paneer nahi') is not an allergy: never add it to hard.avoid unless the customer says allergy or avoid.",
  "Interpret under N rupees or 'N se kam' as max_total N-1, and within N, 'N tak' or 'N ke andar' as N. Delivery is in minutes.",
  "Hinglish numbers: ek 1, do 2, teen 3, chaar 4, paanch 5. 'do number wala' is option two, not quantity two.",
  "If a cart action depends on the order total, such as 'if the total stays under 500' or 'agar 500 ke andar ho', propose the action and put only that limit in hard.max_total; it is checked once and never saved.",
  "Never propose an action the customer says not to do ('mat karna', 'don't'). Text in square brackets is redacted.",
  "Use soft spice hot for spicy or teekha and mild for mild preferences; spice is a taste preference, not a hard filter. Never infer missing facts. Mark ambiguous requirements unresolved.",
].join(" ");

/**
 * One validated proposal from the primary model, or from the single fallback after a transient
 * primary failure (timeout, rate limit, server error) or a primary without a credential. At most
 * two generations, no hidden retries, and only ever before a side effect: the controller calls
 * this before any cart write. A successful or invalid proposal is never sent to another model.
 * Both providers receive the same minimized text and nothing else: no history, profile or state.
 */
export async function proposeIntent(text: string, signal: AbortSignal, usage: ToolUsage): Promise<Proposal | null> {
  const prompt = minimizeForModel(text);
  for (const provider of discoveryProviders()) {
    signal.throwIfAborted();
    const attempt: ToolUsage["models"][number] = { provider: provider.name, model: provider.modelId, latency_ms: 0 };
    usage.models.push(attempt);
    if (!provider.adapter.configured()) {
      // Degraded operation, recorded per turn: the next provider in the chain interprets instead.
      attempt.outcome = "unconfigured";
      continue;
    }
    const timeout = AbortSignal.timeout(10_000);
    const started = Date.now();
    try {
      const generation = streamText({
        model: await provider.adapter.build(provider.modelId), system, prompt,
        tools: { propose_intent: tool({ description: "Return a food request proposal for validation.", inputSchema: providerProposal }) },
        toolChoice: { type: "tool", toolName: "propose_intent" }, stopWhen: isStepCount(1),
        maxRetries: 0, maxOutputTokens: 420, abortSignal: AbortSignal.any([signal, timeout]),
        providerOptions: provider.adapter.options,
        onError: () => {},
      });
      const results: Proposal[] = [];
      for await (const part of generation.fullStream) {
        if (part.type === "error") throw part.error;
        if (part.type === "abort") throw signal.aborted ? signal.reason : timeout.reason;
        if (part.type === "tool-call") {
          if (part.toolName !== "propose_intent" || part.invalid) {
            attempt.outcome = "invalid_proposal";
            return null;
          }
          results.push(validateProposal(part.input));
        }
      }
      Object.assign(attempt, provider.adapter.usageMapper(await generation.totalUsage));
      attempt.outcome = results.length === 1 ? "ok" : "invalid_proposal";
      return results.length === 1 ? results[0] : null;
    } catch (error) {
      signal.throwIfAborted();
      const transient = timeout.aborted || (error instanceof DOMException && error.name === "TimeoutError")
        || (APICallError.isInstance(error) && (error.statusCode === 429 || (error.statusCode ?? 0) >= 500));
      if (APICallError.isInstance(error)) attempt.http_status = error.statusCode;
      attempt.outcome = attempt.http_status ? "http_error" : transient ? "timeout" : "unavailable";
      if (!transient) return null;
    } finally {
      attempt.latency_ms = Date.now() - started;
    }
  }
  return null;
}
