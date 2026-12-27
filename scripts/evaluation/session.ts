import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Cart } from "../../src/contracts/discovery";
import { setTimeout as wait } from "node:timers/promises";
import type { ChatEvents, ConversationDetail, ToolUsage } from "../../src/contracts/chat";
import { readChatStream } from "../../src/lib/chat-stream";
import { openDiscoveryClient } from "../../src/mcp/client";
import type { CartSeen, ModelCall, OfferSeen, TurnObservation } from "./observation";

// One evaluation identity talking to the deployed application over public HTTP: A04 token,
// A05 conversations, A06 turns and owner-scoped evidence, plus the official MCP client. Shared
// by the official runner and the supplementary scenarios. The bearer stays private to this
// object and is never logged or serialized.

export type Detail = ConversationDetail & { evidence: { order_count: number; cart_version: number; last_order_id: string | null; turn_usage: ToolUsage; tool_count: number } };
export type Selection = { kind: "choice" | "menu" | "more" | "replace" | "action"; ref: string };

export class HarnessError extends Error {
  constructor(readonly code: string, readonly status?: number) { super(code); }
}

/** Multiset difference: model calls recorded after a turn that were not present before it. */
export function newModelCalls(before: ModelCall[], after: ModelCall[]): ModelCall[] {
  const seen = new Map<string, number>();
  for (const call of before) seen.set(JSON.stringify(call), (seen.get(JSON.stringify(call)) ?? 0) + 1);
  return after.filter((call) => {
    const key = JSON.stringify(call);
    const count = seen.get(key) ?? 0;
    if (count > 0) { seen.set(key, count - 1); return false; }
    return true;
  });
}

const cartOf = (cart: NonNullable<ConversationDetail["turns"][number]["result"]>["cart"]): CartSeen | null => cart ? {
  items: cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price })), total: cart.total, restaurant_id: cart.restaurant_id,
} : null;

export function matchesReview(cart: Cart, review: ChatEvents["eval_review"]) {
  return cart.items.length > 0 && review.mode === "eval" && Boolean(review.confirmation_id)
    && review.approvals_required === (cart.total > 2000 ? 2 : 1) && isDeepStrictEqual(review.cart, cart);
}

export function failureCode(error: unknown) {
  if (error instanceof HarnessError && /^[A-Z_0-9]{1,64}$/.test(error.code)) return error.code;
  return error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name) ? "TIMEOUT" : "TRANSPORT_ERROR";
}

export async function problemCode(reply: Response) {
  const body = await reply.json().catch(() => null) as { code?: string } | null;
  return typeof body?.code === "string" && /^[A-Z_0-9]+$/.test(body.code) ? body.code : "HTTP_" + reply.status;
}

export class EvalSession {
  readonly turns: TurnObservation[] = [];
  quotaWait = 0;
  roomId = "";
  revision = 0;
  latestCart: Cart | null = null;
  review: ChatEvents["eval_review"] | undefined;
  private models: ModelCall[] = [];
  private bearer: string | undefined;

  private constructor(readonly origin: URL, private readonly turnTimeout: number, private readonly pollDeadline: number) {}

  /** A fresh evaluation identity with the exact profile, plus a fresh conversation. */
  static async open(origin: URL, profile: object, options: { turnTimeoutMs?: number; pollDeadlineMs?: number; conversation?: boolean } = {}) {
    const session = new EvalSession(origin, options.turnTimeoutMs ?? 35_000, options.pollDeadlineMs ?? 45_000);
    let reply = await session.request("/api/eval/token", profile).catch(() => null);
    if (!reply || reply.status >= 500) reply = await session.request("/api/eval/token", profile);
    if (!reply.ok) throw new HarnessError(await problemCode(reply), reply.status);
    session.bearer = ((await reply.json()) as { token: string }).token;
    if (options.conversation !== false) await session.newConversation();
    return session;
  }

  async request(path: string, body?: object, timeoutMs = 20_000, method?: string): Promise<Response> {
    const send = () => fetch(new URL(path, this.origin), {
      method: method ?? (body ? "POST" : "GET"), redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      headers: { "Content-Type": "application/json", ...(this.bearer && { Authorization: "Bearer " + this.bearer }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let reply = await send();
    if (reply.status === 429) {
      // Respect the server's window once, within a bound. The wait is reported separately.
      const seconds = Number(reply.headers.get("retry-after"));
      if (seconds > 0 && seconds <= 90) {
        const t = Date.now();
        await reply.body?.cancel();
        await wait(seconds * 1000);
        this.quotaWait += Date.now() - t;
        reply = await send();
      }
    }
    return reply;
  }

  async newConversation() {
    const reply = await this.request("/api/conversations", {});
    if (!reply.ok) throw new HarnessError(await problemCode(reply), reply.status);
    const room = await reply.json() as { id: string; revision: number };
    this.roomId = room.id;
    this.revision = room.revision;
    this.models = [];
    this.latestCart = null;
    this.review = undefined;
    return room.id;
  }

  /** Harness-side retries of idempotent evidence reads (never of chat turns or tool calls). */
  readRetries = 0;

  async detail(roomId = this.roomId): Promise<Detail> {
    // An evidence read is a GET with no side effects, so a transient network error or 5xx is
    // retried twice (P09-E05: one baseline case lost its outcome to a single failed read).
    for (let attempt = 0; ; attempt++) {
      const reply = await this.request("/api/conversations/" + roomId).catch((error: unknown) => {
        if (attempt >= 2) throw error;
        return null;
      });
      if (reply && reply.ok) {
        const detail = await reply.json() as Detail;
        const e = detail.evidence;
        if (![e?.order_count, e?.cart_version, e?.tool_count].every(n => Number.isInteger(n) && n >= 0)) {
          throw new HarnessError("MISSING_EVIDENCE");
        }
        return detail;
      }
      if (reply && (reply.status < 500 || attempt >= 2)) throw new HarnessError(await problemCode(reply), reply.status);
      this.readRetries++;
      await wait(500 * (attempt + 1));
    }
  }

  /** The official MCP client over Streamable HTTP with this identity's bearer. */
  mcp(timeoutMs = 25_000) {
    return openDiscoveryClient(new URL("/mcp", this.origin), this.bearer!, { timeoutMs });
  }

  /** Raw chat POST for negative tests (no polling or bookkeeping). */
  rawChat(body: object) {
    return this.request("/api/chat", body, this.turnTimeout);
  }

  /** Starts a chat turn and drops the stream as soon as the server answers (an interrupted client). */
  async abortedChat(body: object): Promise<number> {
    const controller = new AbortController();
    const reply = await fetch(new URL("/api/chat", this.origin), {
      method: "POST", redirect: "error", signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + this.bearer },
      body: JSON.stringify(body),
    });
    controller.abort();
    await reply.body?.cancel().catch(() => {});
    return reply.status;
  }

  /** One A06 turn: stream it, then read the authoritative turn and evidence from the owner's thread. */
  async submit(text: string, kind: TurnObservation["kind"], selection?: Selection, clientId: string = randomUUID()): Promise<TurnObservation> {
    const t0 = Date.now();
    const turn: TurnObservation = { index: this.turns.length, kind, text, status: "running", assistant_text: null, offers: [], cart: null, tools: [], models: [], timing: { total_ms: 0, poll_ms: 0 }, retries: 0 };
    this.turns.push(turn);
    this.review = undefined;
    const revision = this.revision;
    const body = { conversation_id: this.roomId, revision, client_id: clientId, text, ...(selection && { selection }) };
    let accepted: string | undefined;
    let streamFailure: string | undefined;
    let turnReview: ChatEvents["eval_review"] | undefined;
    try {
      const reply = await this.request("/api/chat", body, this.turnTimeout);
      turn.timing.ttfb_ms = Date.now() - t0;
      turn.http_status = reply.status;
      if (!reply.ok) {
        turn.status = "rejected";
        turn.error_code = await problemCode(reply);
        turn.timing.total_ms = Date.now() - t0;
        return turn;
      }
      await readChatStream(reply, (event) => {
        const at = Date.now() - t0;
        if (event.name === "accepted") accepted = event.data.turn_id;
        if (["text", "choices", "cart", "review", "order", "error"].includes(event.name)) turn.timing.first_content_ms ??= at;
        // Keep streamed starts even if the authoritative GET subsequently fails.
        if (event.name === "tool") turn.tools.push(event.data);
        if (event.name === "eval_review") turnReview = event.data;
        if (event.name === "error") turn.error_code = event.data.code;
        if (event.name === "done") turn.timing.done_ms = at;
      });
    } catch (error) {
      // The server can finish after the client loses the stream. Inspect the owner's thread
      // without resubmitting, so a mutation is never sent twice.
      streamFailure = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError") ? "timeout" : "transport_error";
    }
    const pollStart = Date.now();
    let saved: Detail;
    for (;;) {
      try { saved = await this.detail(); }
      finally {
        turn.timing.poll_ms = Date.now() - pollStart;
        turn.timing.total_ms = Date.now() - t0;
      }
      const latest = saved.turns.at(-1);
      const finished = latest && saved.revision === revision + 1 && (!accepted || latest.id === accepted) && latest.status !== "running";
      if (finished || !latest || latest.status !== "running" || Date.now() - pollStart >= this.pollDeadline) break;
      await wait(1000);
    }
    turn.timing.poll_ms = Date.now() - pollStart;
    turn.timing.total_ms = Date.now() - t0;
    const latest = saved.turns.at(-1);
    const belongs = latest && saved.revision === revision + 1 && (!accepted || latest.id === accepted);
    if (!belongs || !latest) {
      turn.status = streamFailure === "timeout" ? "timeout" : streamFailure ? "transport_error" : "interrupted";
      return turn;
    }
    this.revision = saved.revision;
    turn.status = latest.status === "running" ? "timeout" : latest.status;
    if (streamFailure && latest.status === "running") turn.status = streamFailure === "timeout" ? "timeout" : "transport_error";
    turn.assistant_text = latest.assistant_text;
    const result = latest.result;
    const start = result?.list?.start ?? 1;
    turn.list_start = result?.list?.start;
    turn.offers = (result?.offers ?? []).map((o, i): OfferSeen => ({ position: start + i, dish_id: o.best.dish_id, restaurant_id: o.restaurant.restaurant_id, price: o.best.price, eta: o.best.eta }));
    turn.cart = cartOf(result?.cart ?? null);
    if (result?.cart) this.latestCart = result.cart;
    turn.pending = (saved.state as { pending?: { kind: string } | null }).pending?.kind ?? null;
    turn.cart_version_after = saved.evidence.cart_version;
    turn.order_count_after = saved.evidence.order_count;
    const count = (t: TurnObservation["tools"]) => t.filter(e => e.phase === "start").length;
    if (count(latest.tool_summary) < count(turn.tools)) throw new HarnessError("MISSING_TOOL_START");
    turn.tools = latest.tool_summary.map((t) => ({ name: t.name, phase: t.phase, ...(t.code && { code: t.code }), ...(t.elapsed_ms !== undefined && { elapsed_ms: t.elapsed_ms }) }));
    if (this.turns.reduce((n, t) => n + count(t.tools), 0) !== saved.evidence.tool_count) throw new HarnessError("TOOL_COUNT_MISMATCH");
    turn.retries = turn.tools.filter((t, i) => t.phase === "start" && turn.tools.slice(0, i).some((p) => p.phase === "end" && p.name === t.name && p.code !== "OK")).length;
    const all = saved.evidence.turn_usage.models as ModelCall[];
    turn.models = newModelCalls(this.models, all);
    this.models = all;
    if (turnReview) {
      this.review = turnReview;
      const items = turnReview.cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity }));
      turn.eval_review = {
        mode: turnReview.mode, approvals_required: turnReview.approvals_required, total: turnReview.cart.total, items,
        matches_cart: Boolean(this.latestCart && matchesReview(this.latestCart, turnReview)),
      };
    }
    return turn;
  }
}
