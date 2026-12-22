import { APICallError, isStepCount, streamText, tool } from "ai";
import type { ChatResult, ToolTrace, ToolUsage } from "../contracts/chat";
import { discoveryTools, type Filters, type Offer } from "../contracts/discovery";
import { configuredMcpEndpoint } from "../mcp/endpoint";
import { openDiscoveryClient } from "../mcp/client";
import { applyHardFilters } from "./discovery-input";
import { discoveryProviders } from "./providers";

type EmitTrace = (trace: ToolTrace) => void;
type Outcome = { result: ChatResult; assistant: string; usage: ToolUsage };
const system = [
  "You are planning a single food discovery search.",
  "Use the restaurant search tool for requests to find food, including requests to order a particular dish.",
  "Use dish or restaurant names only in the query. Keep city, diet, budget, time, and spice words out of the query.",
  "Use structured filters for restrictions and only set filters supported by the request.",
  "Never invent any result or perform ordering. This turn is read-only.",
].join(" ");

function failure(code: string, message: string, usage: ToolUsage, retryable = true): Outcome {
  return { result: { offers: [], cart: null, error: { code, message, retryable } }, assistant: message, usage };
}

function canFallback(error: unknown, timeout: AbortSignal) {
  if (timeout.aborted || (error instanceof DOMException && error.name === "TimeoutError")) return true;
  return APICallError.isInstance(error) && (error.statusCode === 429 || (error.statusCode ?? 0) >= 500);
}

export async function runDiscovery({
  text, constraints, bearer, traceId, signal, emit,
}: {
  text: string; constraints: Filters; bearer: string; traceId: string; signal: AbortSignal; emit: EmitTrace;
}): Promise<Outcome> {
  const usage: ToolUsage = { models: [] };
  const providers = discoveryProviders();
  if (!providers.length) return failure("CHAT_UNAVAILABLE", "Food discovery chat is temporarily unavailable.", usage);
  const configuredLimit = Number(process.env.MCP_MAX_CALLS ?? 6);
  const maxCalls = Number.isInteger(configuredLimit) && configuredLimit >= 1 ? Math.min(configuredLimit, 6) : 6;
  const client = await openDiscoveryClient(configuredMcpEndpoint(), bearer, { traceId, signal });
  let calls = 0;
  async function invoke<Input, Output>(
    name: "search_restaurants" | "view_cart",
    action: (input: Input) => Promise<Output>,
    input: Input,
  ) {
    const started = Date.now();
    emit({ name, phase: "start" });
    calls++;
    try {
      const response = await action(input);
      const code = response && typeof response === "object" && "error" in response
        ? (response.error as ChatResult["error"])?.code ?? "OK" : "OK";
      emit({ name, phase: "end", elapsed_ms: Date.now() - started, code });
      return response;
    } catch (error) {
      emit({ name, phase: "end", elapsed_ms: Date.now() - started, code: "UNAVAILABLE" });
      throw error;
    }
  }

  const verified: { offers?: Offer[]; error?: NonNullable<ChatResult["error"]> } = {};
  try {
    for (const [index, provider] of providers.entries()) {
      if (signal.aborted) throw signal.reason;
      const started = Date.now();
      const timeout = AbortSignal.timeout(10_000);
      let modelAttemptStarted = false;
      try {
        const model = await provider.adapter.build(provider.modelId);
        modelAttemptStarted = true;
        const generation = streamText({
          model,
          system,
          prompt: text,
          stopWhen: isStepCount(1),
          maxRetries: 0,
          maxOutputTokens: 420,
          abortSignal: AbortSignal.any([signal, timeout]),
          onError: () => {},
          providerOptions: provider.name === "groq" ? { groq: { parallelToolCalls: false, reasoningEffort: "low" } } : undefined,
          tools: {
            search_restaurants: tool({
              description: "Find open restaurants with a feasible dish in the current user's city.",
              inputSchema: discoveryTools.search_restaurants.input,
              execute: async (input) => {
                if (calls !== 0 || signal.aborted || timeout.aborted) return { ok: false, code: "CALL_LIMIT" };
                try {
                  const response = await invoke("search_restaurants", (args) => client.call("search_restaurants", args), {
                    ...input, filters: applyHardFilters(input.filters, constraints), limit: 3,
                  });
                  if (response.ok && response.data) verified.offers = response.data.matches.slice(0, 3);
                  else verified.error = response.error;
                } catch {
                  verified.error = { code: "MCP_UNAVAILABLE", message: "The catalogue could not be reached. Try again.", retryable: true };
                }
                return { ok: !verified.error, count: verified.offers?.length ?? 0 };
              },
            }),
          },
        });
        for await (const part of generation.fullStream) {
          if (part.type === "error") throw part.error;
          if (part.type === "abort") throw signal.aborted ? signal.reason : timeout.reason;
        }
        const tokens = await generation.totalUsage;
        usage.models.push({ provider: provider.name, model: provider.modelId, latency_ms: Date.now() - started, ...provider.adapter.usageMapper(tokens) });
        break;
      } catch (error) {
        if (modelAttemptStarted) usage.models.push({ provider: provider.name, model: provider.modelId, latency_ms: Date.now() - started });
        if (signal.aborted) throw signal.reason;
        if (verified.offers || verified.error) break;
        if (calls !== 0 || index + 1 === providers.length || !canFallback(error, timeout)) {
          return failure("PROVIDER_UNAVAILABLE", "Food discovery chat is temporarily unavailable. Try again.", usage);
        }
      }
    }
    if (verified.error) return { result: { offers: [], cart: null, error: verified.error }, assistant: verified.error.message, usage };
    if (!verified.offers) return { result: { offers: [], cart: null, error: null }, assistant: "What dish or cuisine would you like to look for?", usage };

    let cart: ChatResult["cart"] = null;
    if (calls < maxCalls && !signal.aborted) {
      try {
        const response = await invoke("view_cart", (args: Record<string, never>) => client.call("view_cart", args), {});
        if (response.ok) cart = response.data ?? null;
      } catch {
        // Search results were already verified independently of the cart read.
      }
    }
    const offers = verified.offers;
    const assistant = offers.length === 0
      ? "I couldn't find a dish matching those filters. Which preference would you like to adjust?"
      : `I found ${offers.length === 1 ? "one match" : `${offers.length} matches`} in your city.`;
    return { result: { offers, cart, error: null }, assistant, usage };
  } finally {
    await client.close();
  }
}
