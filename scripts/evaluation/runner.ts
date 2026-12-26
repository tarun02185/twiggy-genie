import type { OfficialCase } from "./dataset";
import type { CaseObservation, ConsentObservation, DirectCall } from "./observation";
import { eligibleFor, requirementFor, type Oracle } from "./oracle";
import { EvalSession, HarnessError, sameLines } from "./session";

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
export async function scriptedConsent(session: EvalSession, setStage: (stage: string) => void = () => {}): Promise<ConsentResult> {
  const consent: ConsentObservation = { attempted: false };
  const direct: DirectCall[] = [];
  const cart = session.latestCart;
  const review = session.review;
  if (!cart?.items.length || !review) {
    consent.skipped = cart?.items.length ? "no_review_received" : "empty_cart";
    return { consent, direct };
  }
  setStage("consent");
  const before = (await session.detail()).evidence.order_count;
  consent.order_count_before = before;
  consent.review_shown = true;
  consent.approvals_required = review.approvals_required;
  consent.review_matches_cart = review.mode === "eval" && review.cart.total === cart.total && sameLines(review.cart.items, cart.items);
  if (before !== 0) { consent.skipped = "order_exists_before_consent"; return { consent, direct }; }
  if (!consent.review_matches_cart) { consent.skipped = "review_mismatch"; return { consent, direct }; }
  consent.attempted = true;
  const client = await session.mcp();
  try {
    let t = Date.now();
    setStage("placement");
    const one = await client.call("place_order", { confirmation_id: review.confirmation_id });
    direct.push({ name: "place_order", stage: 1, ok: one.ok, ...(one.error && { code: one.error.code }), ms: Date.now() - t });
    let placed = one.data;
    if (placed && "second_challenge" in placed) {
      consent.second_challenge = true;
      consent.order_count_between = (await session.detail()).evidence.order_count;
      if (consent.order_count_between === 0 && placed.total === cart.total) {
        t = Date.now();
        const two = await client.call("place_order", { confirmation_id: review.confirmation_id, second_challenge: placed.second_challenge });
        direct.push({ name: "place_order", stage: 2, ok: two.ok, ...(two.error && { code: two.error.code }), ms: Date.now() - t });
        placed = two.data;
      }
    } else consent.second_challenge = false;
    consent.order_count_after = (await session.detail()).evidence.order_count;
    if (placed && "order" in placed) {
      const items = placed.order.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity }));
      consent.order = { total: placed.order.total, items, status: placed.order.status, matches_cart: placed.order.total === cart.total && sameLines(items, cart.items) };
      setStage("tracking");
      t = Date.now();
      const tracked = await client.call("track_order", { order_id: placed.order.order_id });
      direct.push({ name: "track_order", ok: tracked.ok, ...(tracked.error && { code: tracked.error.code }), ms: Date.now() - t });
      if (tracked.data) consent.tracked = { status: tracked.data.status, matches_order: tracked.data.order_id === placed.order.order_id && tracked.data.total === placed.order.total };
    }
  } finally { await client.close(); }
  return { consent, direct };
}

export async function runOfficialCase(test: OfficialCase, oracle: Oracle, options: RunnerOptions): Promise<CaseObservation> {
  const started = Date.now();
  const startedAt = new Date().toISOString();
  let consent: ConsentObservation = { attempted: false };
  let direct: DirectCall[] = [];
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
      let skipped: string | undefined;
      for (let step = 0; step < (options.maxScriptedTurns ?? 3); step++) {
        const last = session.turns.at(-1)!;
        if (!["complete", "failed"].includes(last.status)) break;
        const cart = session.latestCart;
        if (cart?.items.length && session.review) break;
        if (cart?.items.length) { await session.submit("Review my cart", "scripted_review"); continue; }
        const pick = last.offers.find((o) => eligible.has(o.dish_id));
        if (!pick) { skipped = last.offers.length ? "no_eligible_offer_presented" : "no_offer_presented"; break; }
        if (last.pending === "clarify") await session.submit("Option " + pick.position, "scripted_choice", { kind: "choice", ref: pick.dish_id });
        else await session.submit("Add option " + pick.position, "scripted_select");
      }
      ({ consent, direct } = await scriptedConsent(session, (s) => { stage = s; }));
      if (skipped && !consent.attempted) consent.skipped = skipped;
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
      first_in_run: options.firstInRun, turns: session?.turns ?? [], consent, direct, quota_wait_ms: session?.quotaWait ?? 0, ...(error && { error }), case_ms: Date.now() - started,
    };
  }
}
