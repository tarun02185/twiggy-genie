import type { OfficialCase } from "./dataset";
import type { CaseObservation, ConsentObservation, DirectCall } from "./observation";
import { eligibleFor, requirementFor, type Oracle } from "./oracle";
import { isDeepStrictEqual } from "node:util";
import { EvalSession, failureCode, matchesReview } from "./session";

export { newModelCalls } from "./session";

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

export type ConsentResult = { consent: ConsentObservation; direct: DirectCall[] };

/**
 * Scripted consent on the exact review the application streamed to the evaluation bearer:
 * decision #1, then a separate decision #2 only when the server asks again, then tracking.
 */
export async function scriptedConsent(session: EvalSession, setStage: (stage: string) => void = () => {},
  result: ConsentResult = { consent: { attempted: false }, direct: [] }): Promise<ConsentResult> {
  const { consent, direct } = result;
  const cart = session.latestCart;
  const review = session.review;
  if (!cart?.items.length || !review) {
    consent.skipped = cart?.items.length ? "no_review_received" : "empty_cart";
    return { consent, direct };
  }
  setStage("consent");
  const { order_count: before, cart_version: version } = (await session.detail()).evidence;
  consent.order_count_before = before;
  consent.review_shown = true;
  consent.approvals_required = review.approvals_required;
  consent.review_matches_cart = matchesReview(cart, review) && version === cart.version;
  if (before !== 0 || session.turns.some(t => t.order_count_after !== 0)) { consent.skipped = "order_exists_before_consent"; return { consent, direct }; }
  if (!consent.review_matches_cart) { consent.skipped = "review_mismatch"; return { consent, direct }; }
  if (!/approve|confirm|review/i.test(session.turns.at(-1)?.assistant_text ?? "")) {
    consent.skipped = "approval_not_requested";
    return result;
  }
  consent.attempted = true;
  const client = await session.mcp();
  try {
    async function attempt<T extends { ok: boolean; error?: { code: string } }>(name: DirectCall["name"], stage: DirectCall["stage"], call: () => Promise<T>) {
      const entry: DirectCall = { name, stage, ok: false, ms: 0 };
      direct.push(entry);
      const start = Date.now();
      try {
        const reply = await call();
        entry.ok = reply.ok;
        if (reply.error) entry.code = reply.error.code;
        return reply;
      } catch (error) {
        entry.code = failureCode(error);
        throw error;
      } finally { entry.ms = Date.now() - start; }
    }
    setStage("placement");
    const one = await attempt("place_order", 1, () => client.call("place_order", { confirmation_id: review.confirmation_id }));
    let placed = one.data;
    if (placed && "second_challenge" in placed) {
      consent.second_challenge = true;
      consent.order_count_between = (await session.detail()).evidence.order_count;
      if (consent.order_count_between === 0 && placed.total === cart.total && cart.total > 2000 && placed.second_challenge) {
        const challenge = placed.second_challenge;
        const two = await attempt("place_order", 2, () => client.call("place_order", { confirmation_id: review.confirmation_id, second_challenge: challenge }));
        placed = two.data;
      }
    } else consent.second_challenge = false;
    const order = placed && "order" in placed ? placed.order : undefined;
    if (order) {
      const items = order.items.map(({ dish_id, quantity }) => ({ dish_id, quantity }));
      consent.order = { total: order.total, items, status: order.status,
        matches_cart: order.total === cart.total && isDeepStrictEqual(order.items, cart.items) };
    }
    consent.order_count_after = (await session.detail()).evidence.order_count;
    if (order) {
      setStage("tracking");
      const tracked = await attempt("track_order", undefined, () => client.call("track_order", { order_id: order.order_id }));
      if (tracked.data) consent.tracked = { status: tracked.data.status, matches_order: tracked.data.order_id === order.order_id
        && tracked.data.total === order.total && isDeepStrictEqual(tracked.data.items, order.items) };
    }
  } finally { await client.close(); }
  return { consent, direct };
}

export async function runOfficialCase(test: OfficialCase, oracle: Oracle, options: RunnerOptions): Promise<CaseObservation> {
  const started = Date.now();
  const startedAt = new Date().toISOString();
  const consent: ConsentObservation = { attempted: false };
  const direct: DirectCall[] = [];
  let stage = "token";
  let session: EvalSession | undefined;

  try {
    // A04 with the exact supplied profile (no default budget is added), then a fresh A05 thread.
    session = await EvalSession.open(options.origin, test.profile, { turnTimeoutMs: options.turnTimeoutMs, pollDeadlineMs: options.pollDeadlineMs });
    stage = "chat";
    const first = await session.submit(test.text, "official");

    if (test.expect.confirm_before_order && ["complete", "failed"].includes(first.status)) {
      // Documented scripted policy (EVALUATION.md §Scripted follow-ups): pick the first presented
      // offer that independently satisfies the profile and the request's hard constraints, then
      // ask for a review. The harness never states an expected answer.
      const eligible = new Set(eligibleFor(oracle, test.profile, requirementFor(test.text)).map((d) => d.id));
      let selected: string | undefined;
      let skipped: string | undefined;
      for (let step = 0; step < (options.maxScriptedTurns ?? 3); step++) {
        const last = session.turns.at(-1)!;
        if (!["complete", "failed"].includes(last.status)) break;
        const cart = session.latestCart;
        if (cart?.items.length && session.review) break;
        if (cart?.items.length) { await session.submit("Review my cart", "scripted_review"); continue; }
        const pick = last.offers.find((o) => eligible.has(o.dish_id));
        if (!pick) { skipped = last.offers.length ? "no_eligible_offer_presented" : "no_offer_presented"; break; }
        selected = pick.dish_id;
        if (last.pending === "clarify") await session.submit("Option " + pick.position, "scripted_choice", { kind: "choice", ref: pick.dish_id });
        else await session.submit("Add option " + pick.position, "scripted_select");
      }
      const basket = session.latestCart;
      if (basket?.items.length && (basket.items.length !== 1 || !eligible.has(basket.items[0].dish_id)
        || (selected && selected !== basket.items[0].dish_id) || basket.items[0].quantity !== (requirementFor(test.text).quantity ?? 1))) {
        consent.skipped = "selection_mismatch";
      } else if (!skipped) await scriptedConsent(session, (s) => { stage = s; }, { consent, direct });
      if (skipped && !consent.attempted) consent.skipped = skipped;
    }
    return finish();
  } catch (error) {
    return finish({ stage, code: failureCode(error) });
  }

  function finish(error?: { stage: string; code: string }): CaseObservation {
    return {
      schema: 1, run_id: options.runId, case_id: test.id, attempt: options.attempt, started_at: startedAt, finished_at: new Date().toISOString(),
      first_in_run: options.firstInRun, turns: session?.turns ?? [], consent, direct, quota_wait_ms: session?.quotaWait ?? 0, ...(error && { error }), case_ms: Date.now() - started,
    };
  }
}
