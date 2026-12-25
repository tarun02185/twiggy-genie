import { runConversation, UncertainEdit } from "../../../ai/conversation";
import { safeUserText } from "../../../ai/discovery-input";
import { chatInput, type ChatEvents, type ChatResult, type ToolTrace } from "../../../contracts/chat";
import { claimTurn, finishTurn, saveUncertainAttempt } from "../../../db/repositories/conversations";
import { ChatError, chatProblem, getChatContext } from "../../../server/chat-context";
import { problem, readJson } from "../../../server/http";
import { consumeRateWindow } from "../../../server/rate";
import { verifyVoiceDraft, voiceEnabled } from "../../../server/voice";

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
  if (result?.review_id) emit("review", { review_id: result.review_id });
  if (result?.order) emit("order", { order: result.order });
  if (result?.offers.length || result?.actions?.length) emit("choices", { offers: result.offers, list: result.list, actions: result.actions, reasons: result.reasons });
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
    if (input.selection && !["menu", "choice", "more", "replace", "action", "welcome"].includes(input.selection.kind)) {
      throw new ChatError(422, "ACTION_UNAVAILABLE", "Choose an available conversation action.");
    }
    // P07.9: a voice draft is recognised on the server and can never carry an approval.
    let voice = false;
    if (input.voice_draft !== undefined) {
      if (context.mode !== "web" || !voiceEnabled()) throw new ChatError(422, "VOICE_UNAVAILABLE", "Voice is unavailable. Send your message as text.");
      if (input.review_id !== undefined || input.stage_nonce !== undefined || input.selection !== undefined) {
        throw new ChatError(422, "VOICE_APPROVAL_REFUSED", "A voice message can't confirm an order. Use the buttons on the order review.");
      }
      if (!verifyVoiceDraft(input.voice_draft, context, input.conversation_id)) {
        throw new ChatError(422, "VOICE_DRAFT_EXPIRED", "That voice draft has expired. Clear the voice draft to type a new message or record again.");
      }
      voice = true;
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
      const outcome = await runConversation(context, claim, input, text, (event) => {
        tools.push(event);
        emit("tool", event);
      }, signal, { voice }).catch(async (error: unknown) => {
        if (error instanceof UncertainEdit) {
          await saveUncertainAttempt(context, claim.turn, tools, error.usage);
          return null;
        }
        throw error;
      });
      if (!outcome) {
        emit("error", { code: "CHECK_CART", retryable: false });
        return;
      }
      const result = await finishTurn(context, claim.turn, {
        status: outcome.result.error ? "failed" : "complete", assistantText: outcome.assistant,
        output: outcome.result, tools, usage: outcome.usage, state: outcome.state,
      });
      if (result === null) {
        emit("error", { code: "STALE_CONVERSATION", retryable: false });
        return;
      }
      // Ephemeral, evaluation bearer only. Never included in ChatResult, replay or traces.
      if (context.mode === "eval" && outcome.evalReview && !result.output.error) {
        emit("eval_review", outcome.evalReview);
      }
      sendResult(emit, result.output, result.assistant, result.revision);
    });
  } catch (error) {
    return chatProblem(error);
  }
}
