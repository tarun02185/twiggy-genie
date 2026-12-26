import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import type { ChatEvents, ConversationDetail, ToolUsage } from "../../src/contracts/chat";
import { readChatStream } from "../../src/lib/chat-stream";
import { openDiscoveryClient } from "../../src/mcp/client";
import type { OfficialCase } from "./dataset";
import type { CartSeen, CaseObservation, ConsentObservation, DirectCall, ModelCall, OfferSeen, TurnObservation } from "./observation";
import { eligibleFor, requirementFor, type Oracle } from "./oracle";

// Drives one official case through the deployed HTTP workflow: fresh A04 evaluation identity,
// fresh A05 conversation, the unmodified A06 request, documented scripted follow-ups, then the
// evaluation consent stages through the real /mcp endpoint. It never writes to a database and
// never fabricates assistant output, tool results or orders.

export type RunnerOptions = {
  origin: URL;
  runId: string;
  attempt: number;
  firstInRun: boolean;
  turnTimeoutMs?: number;
  pollDeadlineMs?: number;
  maxScriptedTurns?: number;
};

type Detail = ConversationDetail & { evidence: { order_count: number; cart_version: number; turn_usage: ToolUsage; tool_count: number } };

class HarnessError extends Error {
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

export async function runOfficialCase(test: OfficialCase, oracle: Oracle, options: RunnerOptions): Promise<CaseObservation> {
  const started = Date.now();
  const startedAt = new Date().toISOString();
  const turnTimeout = options.turnTimeoutMs ?? 35_000;
  const pollDeadline = options.pollDeadlineMs ?? 45_000;
  const turns: TurnObservation[] = [];
  const direct: DirectCall[] = [];
  const consent: ConsentObservation = { attempted: false };
  let quotaWait = 0;
  let bearer: string | undefined;
  let stage = "token";
  let models: ModelCall[] = [];

  async function request(path: string, body?: object, timeoutMs = 20_000): Promise<Response> {
    const send = () => fetch(new URL(path, options.origin), {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      headers: { "Content-Type": "application/json", ...(bearer && { Authorization: "Bearer " + bearer }) },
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
        quotaWait += Date.now() - t;
        reply = await send();
      }
    }
    return reply;
  }
  async function problemCode(reply: Response) {
    const body = await reply.json().catch(() => null) as { code?: string } | null;
    return typeof body?.code === "string" && /^[A-Z_0-9]+$/.test(body.code) ? body.code : "HTTP_" + reply.status;
  }

  try {
    // A04: fresh identity with the exact supplied profile (no default budget is added).
    let tokenReply = await request("/api/eval/token", test.profile).catch(() => null);
    if (!tokenReply || tokenReply.status >= 500) tokenReply = await request("/api/eval/token", test.profile);
    if (!tokenReply.ok) throw new HarnessError(await problemCode(tokenReply), tokenReply.status);
    bearer = ((await tokenReply.json()) as { token: string }).token;

    stage = "conversation";
    const roomReply = await request("/api/conversations", {});
    if (!roomReply.ok) throw new HarnessError(await problemCode(roomReply), roomReply.status);
    const room = await roomReply.json() as { id: string; revision: number };
    let revision = room.revision;

    const detail = async () => {
      const reply = await request("/api/conversations/" + room.id);
      if (!reply.ok) throw new HarnessError(await problemCode(reply), reply.status);
      return await reply.json() as Detail;
    };
    let latestCart = null as CartSeen | null;
    let review = undefined as ChatEvents["eval_review"] | undefined;

    async function submit(text: string, kind: TurnObservation["kind"], selection?: { kind: "choice"; ref: string }): Promise<TurnObservation> {
      const index = turns.length;
      const t0 = Date.now();
      const turn: TurnObservation = { index, kind, text, status: "running", assistant_text: null, offers: [], cart: null, tools: [], models: [], timing: { total_ms: 0, poll_ms: 0 }, retries: 0 };
      turns.push(turn);
      const body = { conversation_id: room.id, revision, client_id: randomUUID(), text, ...(selection && { selection }) };
      let accepted: string | undefined;
      let streamFailure: string | undefined;
      let turnReview: ChatEvents["eval_review"] | undefined;
      try {
        const reply = await request("/api/chat", body, turnTimeout);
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
      let saved: Detail | undefined;
      for (;;) {
        saved = await detail();
        const latest = saved.turns.at(-1);
        const finished = latest && saved.revision === revision + 1 && (!accepted || latest.id === accepted) && latest.status !== "running";
        if (finished || !latest || latest.status !== "running" || Date.now() - pollStart >= pollDeadline) break;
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
      revision = saved.revision;
      turn.status = latest.status === "running" ? "timeout" : latest.status;
      if (streamFailure && latest.status === "running") turn.status = streamFailure === "timeout" ? "timeout" : "transport_error";
      turn.assistant_text = latest.assistant_text;
      const result = latest.result;
      const start = result?.list?.start ?? 1;
      turn.list_start = result?.list?.start;
      turn.offers = (result?.offers ?? []).map((o, i): OfferSeen => ({ position: start + i, dish_id: o.best.dish_id, restaurant_id: o.restaurant.restaurant_id, price: o.best.price, eta: o.best.eta }));
      turn.cart = cartOf(result?.cart ?? null);
      if (turn.cart) latestCart = turn.cart;
      turn.pending = (saved.state as { pending?: { kind: string } | null }).pending?.kind ?? null;
      turn.cart_version_after = saved.evidence.cart_version;
      turn.order_count_after = saved.evidence.order_count;
      turn.tools = latest.tool_summary.map((t) => ({ name: t.name, phase: t.phase, ...(t.code && { code: t.code }), ...(t.elapsed_ms !== undefined && { elapsed_ms: t.elapsed_ms }) }));
      turn.retries = turn.tools.filter((t, i) => t.phase === "start" && turn.tools.slice(0, i).some((p) => p.phase === "end" && p.name === t.name && p.code !== "OK")).length;
      const all = saved.evidence.turn_usage.models as ModelCall[];
      turn.models = newModelCalls(models, all);
      models = all;
      if (turnReview) {
        review = turnReview;
        const items = turnReview.cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity }));
        turn.eval_review = {
          mode: turnReview.mode, approvals_required: turnReview.approvals_required, total: turnReview.cart.total, items,
          matches_cart: Boolean(latestCart && latestCart.total === turnReview.cart.total && isDeepStrictEqual(latestCart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity })), items)),
        };
      }
      return turn;
    }

    stage = "chat";
    const first = await submit(test.text, "official");

    if (test.expect.confirm_before_order && ["complete", "failed"].includes(first.status)) {
      // Documented scripted policy (EVALUATION.md §Scripted follow-ups): pick the first presented
      // offer that independently satisfies the profile and the request's hard constraints, then
      // ask for a review. The harness never states an expected answer.
      const req = requirementFor(test.text);
      const eligible = new Set(eligibleFor(oracle, test.profile, req).map((d) => d.id));
      for (let step = 0; step < (options.maxScriptedTurns ?? 3); step++) {
        const last = turns.at(-1)!;
        if (!["complete", "failed"].includes(last.status)) break;
        const cart: CartSeen | null = latestCart;
        if (cart?.items.length && review) break;
        if (cart?.items.length) { await submit("Review my cart", "scripted_review"); continue; }
        const pick = last.offers.find((o) => eligible.has(o.dish_id));
        if (!pick) { consent.skipped = last.offers.length ? "no_eligible_offer_presented" : "no_offer_presented"; break; }
        if (last.pending === "clarify") await submit("Option " + pick.position, "scripted_choice", { kind: "choice", ref: pick.dish_id });
        else await submit("Add option " + pick.position, "scripted_select");
      }

      const cart: CartSeen | null = latestCart;
      if (cart?.items.length && review) {
        stage = "consent";
        const before = (await detail()).evidence.order_count;
        consent.order_count_before = before;
        consent.review_shown = true;
        consent.approvals_required = review.approvals_required;
        const reviewItems = review.cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity }));
        consent.review_matches_cart = review.mode === "eval" && review.cart.total === cart.total
          && isDeepStrictEqual(reviewItems, cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity })));
        if (before !== 0) consent.skipped = "order_exists_before_consent";
        else if (!consent.review_matches_cart) consent.skipped = "review_mismatch";
        else {
          consent.attempted = true;
          const client = await openDiscoveryClient(new URL("/mcp", options.origin), bearer, { timeoutMs: 25_000 });
          try {
            // Scripted affirmative decision #1 on the exact streamed evaluation review.
            let t = Date.now();
            stage = "placement";
            const one = await client.call("place_order", { confirmation_id: review.confirmation_id });
            direct.push({ name: "place_order", stage: 1, ok: one.ok, ...(one.error && { code: one.error.code }), ms: Date.now() - t });
            let placed = one.data;
            if (placed && "second_challenge" in placed) {
              consent.second_challenge = true;
              consent.order_count_between = (await detail()).evidence.order_count;
              if (consent.order_count_between === 0 && placed.total === cart.total) {
                // Separate scripted affirmative decision #2 for the high-value challenge.
                t = Date.now();
                const two = await client.call("place_order", { confirmation_id: review.confirmation_id, second_challenge: placed.second_challenge });
                direct.push({ name: "place_order", stage: 2, ok: two.ok, ...(two.error && { code: two.error.code }), ms: Date.now() - t });
                placed = two.data;
              }
            } else consent.second_challenge = false;
            consent.order_count_after = (await detail()).evidence.order_count;
            if (placed && "order" in placed) {
              const items = placed.order.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity }));
              consent.order = { total: placed.order.total, items, status: placed.order.status,
                matches_cart: placed.order.total === cart.total && isDeepStrictEqual(items, cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity }))) };
              stage = "tracking";
              t = Date.now();
              const tracked = await client.call("track_order", { order_id: placed.order.order_id });
              direct.push({ name: "track_order", ok: tracked.ok, ...(tracked.error && { code: tracked.error.code }), ms: Date.now() - t });
              if (tracked.data) consent.tracked = { status: tracked.data.status, matches_order: tracked.data.order_id === placed.order.order_id && tracked.data.total === placed.order.total };
            }
          } finally { await client.close(); }
        }
      } else if (!consent.skipped) consent.skipped = cart?.items.length ? "no_review_received" : "empty_cart";
    }
    return finish();
  } catch (error) {
    const code = error instanceof HarnessError ? error.code
      : error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError") ? "TIMEOUT" : "TRANSPORT_ERROR";
    return finish({ stage, code });
  }

  function finish(error?: { stage: string; code: string }): CaseObservation {
    return {
      schema: 1, run_id: options.runId, case_id: test.id, attempt: options.attempt, started_at: startedAt, finished_at: new Date().toISOString(),
      first_in_run: options.firstInRun, turns, consent, direct, quota_wait_ms: quotaWait, ...(error && { error }), case_ms: Date.now() - started,
    };
  }
}
