import { applyHardFilters, discoveryConstraints, safeUserText } from "../../../ai/discovery-input";
import { runDiscovery } from "../../../ai/discovery-workflow";
import { chatInput, type ChatEvents, type ChatResult, type ToolTrace, type ToolUsage, type TurnStatus } from "../../../contracts/chat";
import { claimTurn, finishTurn, getConversation } from "../../../db/repositories/conversations";
import { openDiscoveryClient } from "../../../mcp/client";
import { configuredMcpEndpoint } from "../../../mcp/endpoint";
import { ChatError, chatProblem, getChatContext } from "../../../server/chat-context";
import { issueDiscoveryCredential } from "../../../server/credentials";
import { problem, readJson } from "../../../server/http";
import { consumeRateWindow } from "../../../server/rate";

export const runtime = "nodejs";
export const maxDuration = 60;

type Emit = <Name extends keyof ChatEvents>(name: Name, value: ChatEvents[Name]) => void;

function chatStream(request: Request, turnId: string, revision: number, run: (emit: Emit, signal: AbortSignal) => Promise<void>) {
  const local = new AbortController();
  const signal = AbortSignal.any([request.signal, local.signal, AbortSignal.timeout(30_000)]);
  const encoder = new TextEncoder();
  let sequence = 0;
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const emit: Emit = (name, value) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`id: ${turnId}.${++sequence}\nevent: ${name}\ndata: ${JSON.stringify(value)}\n\n`));
      };
      emit("accepted", { turn_id: turnId, revision });
      void run(emit, signal).catch(() => {
        emit("error", { code: "UNAVAILABLE", retryable: true });
      }).finally(() => {
        if (!closed) {
          closed = true;
          controller.close();
        }
      });
    },
    cancel() {
      closed = true;
      local.abort();
    },
  });
  return new Response(body, { headers: {
    "Cache-Control": "no-store", "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no",
  } });
}

function sendResult(emit: Emit, result: ChatResult | null, assistant: string | null, revision: number) {
  if (result?.offers.length) emit("choices", { offers: result.offers });
  if (result?.cart) emit("cart", { cart: result.cart });
  if (result?.error) emit("error", { code: result.error.code, retryable: result.error.retryable });
  if (assistant) emit("text", { delta: assistant });
  emit("done", { revision });
}

export async function POST(request: Request): Promise<Response> {
  try {
    const parsed = chatInput.safeParse(await readJson(request));
    if (!parsed.success) throw new ChatError(400, "INVALID_INPUT", "Send a valid conversation request of at most 2,000 characters.");
    const input = parsed.data;
    const context = await getChatContext(request, true);
    if ((input.selection && input.selection.kind !== "menu") || input.review_id || input.stage_nonce) {
      throw new ChatError(422, "ACTION_UNAVAILABLE", "Choose an available conversation action.");
    }
    const limit = await consumeRateWindow(context.db, "chat", context.ownerId, 20);
    if (!limit.allowed) return problem(429, "RATE_LIMITED", "Try again after the current window.", { "Retry-After": String(limit.retryAfter) });
    const text = safeUserText(input.text, context.address);
    const claim = await claimTurn(context, input, text);
    if (claim.kind === "error") throw claim.error;
    if (claim.kind === "replay") return chatStream(request, claim.row.id, claim.revision - 1, async (emit) => {
      for (const trace of claim.row.tool_summary) emit("tool", trace);
      sendResult(emit, claim.row.result, claim.row.assistant_text, claim.revision);
    });

    return chatStream(request, claim.turn.id, claim.revision, async (emit, signal) => {
      const tools: ToolTrace[] = [];
      const requestConstraints = discoveryConstraints(text);
      const { clarify } = requestConstraints;
      const hard = applyHardFilters(requestConstraints.hard, claim.state.hard);
      let output: ChatResult = { offers: [], cart: null, error: null };
      let assistant = clarify ?? "";
      let usage: ToolUsage = { models: [] };
      let status: Exclude<TurnStatus, "running"> = "complete";
      if (!clarify) {
        try {
          const bearer = context.mode === "eval"
            ? context.bearer : await issueDiscoveryCredential(context.db, context.ownerId, context.sessionId, claim.turn.conversationId);
          if (!bearer) throw new ChatError(401, "UNAUTHENTICATED", "Sign in again to continue.");
          const trace = (event: ToolTrace) => { tools.push(event); emit("tool", event); };
          const outcome = input.selection ? await runMenu(input.selection.ref, hard, bearer, trace, signal, context, claim.turn.conversationId)
            : await runDiscovery({ text, constraints: hard, bearer, signal, traceId: claim.turn.id, emit: trace });
          output = outcome.result;
          assistant = outcome.assistant;
          usage = outcome.usage;
          if (output.error) status = "failed";
        } catch (error) {
          status = signal.aborted ? "interrupted" : "failed";
          const code = signal.aborted ? "TURN_INTERRUPTED" : error instanceof ChatError ? error.code : "MCP_UNAVAILABLE";
          assistant = signal.aborted ? "That search was interrupted. Try again."
            : error instanceof ChatError ? error.message : "The catalogue could not be reached. Try again.";
          output.error = { code, message: assistant, retryable: code !== "UNAUTHENTICATED" };
        }
      }
      const result = await finishTurn(context, claim.turn, {
        status, assistantText: assistant, output, tools, usage,
        state: {
          ...claim.state, hard, choices: output.offers.map((offer) => offer.best.dish_id),
          focus: null, pending: null, cartVersion: output.cart?.version ?? context.cartVersion,
        },
      });
      if (result === null) {
        emit("error", { code: "STALE_CONVERSATION", retryable: false });
        return;
      }
      sendResult(emit, result.output, result.assistant, result.revision);
    });
  } catch (error) {
    return chatProblem(error);
  }
}

async function runMenu(
  ref: string, filters: ReturnType<typeof applyHardFilters>, bearer: string, emit: (trace: ToolTrace) => void,
  signal: AbortSignal, context: Awaited<ReturnType<typeof getChatContext>>, conversationId: string,
) {
  const detail = await getConversation(context, conversationId);
  const visible = detail.turns.flatMap((turn) => turn.result?.offers ?? []).find((offer) => offer.best.dish_id === ref);
  if (!visible) throw new ChatError(404, "NOT_FOUND", "Search for this restaurant again to open its menu.");
  const client = await openDiscoveryClient(configuredMcpEndpoint(), bearer, { signal });
  try {
    const started = Date.now();
    emit({ name: "get_menu", phase: "start" });
    const response = await client.call("get_menu", { restaurant_id: visible.restaurant.restaurant_id, filters, limit: 3 });
    emit({ name: "get_menu", phase: "end", elapsed_ms: Date.now() - started, code: response.error?.code ?? "OK" });
    const offers = response.data?.dishes.map((best) => ({ best, restaurant: response.data!.restaurant })) ?? [];
    const result: ChatResult = { offers, cart: null, error: response.error ?? null };
    const assistant = response.error?.message
      ?? (offers.length ? `Matching dishes from ${visible.restaurant.name}.` : "No dishes from this menu match your current filters.");
    return { result, assistant, usage: { models: [] } };
  } finally {
    await client.close();
  }
}
