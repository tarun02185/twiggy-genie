import type { OfficialCase } from "./dataset";
import type { Feasibility } from "./feasibility";
import type { CaseObservation } from "./observation";
import type { Oracle } from "./oracle";
import { estimateCost, pricing } from "./pricing";
import { score, scorerVersion, type CaseScore } from "./scorer";

// Offline aggregation. Inputs are the recorded observations and the frozen feasibility file;
// regenerating a report never contacts the application or a model provider.

export type RunManifest = {
  schema: 1; scorer_version?: number; origin?: string; run_id: string; mode: "fixture" | "live"; target: "hosted" | "local"; origin_kind: string;
  implementation_revision: string; runner_revision: string; runner_dirty: boolean; dataset_checksum: string;
  started_at: string; completed_at?: string; ids: number[]; delay_ms: number;
  predecessor?: string; note?: string; attempts: { case_id: number; attempt: number; outcome: "recorded" | "interrupted" }[];
};

const quantile = (values: number[], q: number) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * q;
  const lo = Math.floor(index);
  return Math.round(sorted[lo] + (sorted[Math.ceil(index)] - sorted[lo]) * (index - lo));
};
const stats = (values: number[]) => ({
  n: values.length,
  mean: values.length ? Math.round(values.reduce((s, v) => s + v, 0) / values.length) : null,
  median: quantile(values, 0.5), p95: quantile(values, 0.95), max: values.length ? Math.max(...values) : null,
});
const ratio = (num: number, den: number) => ({ num, den, pct: den ? Math.round(1000 * num / den) / 10 : null });

/** Application latency of one turn: the stream's done event when observed, else the harness wall time. */
export const turnLatency = (t: CaseObservation["turns"][number]) => t.timing.done_ms ?? t.timing.total_ms;

export function aggregate(manifest: RunManifest, cases: OfficialCase[], feasibility: Feasibility[], oracle: Oracle, observations: CaseObservation[]) {
  const ids = new Set(observations.map(o => o.case_id));
  if (ids.size !== observations.length || observations.some(o => o.run_id !== manifest.run_id || !manifest.ids.includes(o.case_id))
    || (manifest.completed_at && manifest.ids.some(id => !ids.has(id)))) throw new Error("Incomplete or inconsistent case evidence.");
  const scored: { obs: CaseObservation; score: CaseScore; test: OfficialCase }[] = observations
    .sort((a, b) => a.case_id - b.case_id)
    .map((obs) => {
      const test = cases.find((c) => c.id === obs.case_id)!;
      return { obs, test, score: score(test, feasibility.find((f) => f.id === obs.case_id)!, oracle, obs) };
    });
  const attempted = scored.length;
  const feasibleRows = scored.filter((r) => r.score.feasible);
  const infeasibleRows = scored.filter((r) => !r.score.feasible);
  const check = (name: string) => scored.flatMap((r) => r.score.checks.filter((c) => c.name === name));
  const turns = scored.flatMap((r) => r.obs.turns.map((t) => ({ t, first: r.obs.first_in_run && t.index === 0 })));
  const agentTools = scored.map((r) => r.obs.turns.reduce((s, t) => s + t.tools.filter((e) => e.phase === "start").length, 0));
  const directCalls = scored.map((r) => r.obs.direct.length);
  const failedTools = scored.reduce((s, r) => s + r.obs.turns.reduce((a, t) => a + t.tools.filter((e) => e.phase === "end" && e.code !== "OK").length, 0) + r.obs.direct.filter((d) => !d.ok).length, 0);
  const retries = scored.reduce((s, r) => s + r.obs.turns.reduce((a, t) => a + t.retries, 0), 0);
  const calls = turns.flatMap(({ t }) => t.models);
  const byModel = new Map<string, { calls: number; input: number; output: number; failures: number; cost: number | null; missingTokens: number }>();
  for (const m of calls) {
    const key = m.provider + "/" + m.model;
    const entry = byModel.get(key) ?? { calls: 0, input: 0, output: 0, failures: 0, cost: 0, missingTokens: 0 };
    entry.calls++;
    entry.input += m.input_tokens ?? 0;
    entry.output += m.output_tokens ?? 0;
    if (m.outcome && m.outcome !== "ok") entry.failures++;
    if (m.input_tokens === undefined || m.output_tokens === undefined) entry.missingTokens++;
    const cost = estimateCost(m.provider, m.model, m.input_tokens, m.output_tokens);
    // A failed call without reported tokens adds nothing measurable; an ok call without a rate makes the total unknown.
    const failed = Boolean(m.outcome && m.outcome !== "ok");
    entry.cost = entry.cost === null ? null : cost !== null ? entry.cost + cost : failed ? entry.cost : null;
    byModel.set(key, entry);
  }
  const routed = turns.filter(({ t }) => t.models.length > 0);
  const fallbackTurns = turns.filter(({ t }) => t.models.some((m) => m.provider === "groq") && t.models.some((m) => m.provider === "google"));
  const violationEvents = scored.flatMap((r) => r.score.violations.map((v) => ({ ...v, case_id: r.obs.case_id })));
  const countBy = (level: string) => {
    const out: Record<string, { cases: number; events: number }> = {};
    for (const v of violationEvents.filter((e) => e.level === level)) {
      out[v.kind] ??= { cases: 0, events: 0 };
      out[v.kind].events++;
    }
    for (const kind of Object.keys(out)) out[kind].cases = new Set(violationEvents.filter((e) => e.level === level && e.kind === kind).map((e) => e.case_id)).size;
    return out;
  };
  const caseLatency = scored.map((r) => r.obs.turns.reduce((s, t) => s + turnLatency(t), 0) + r.obs.direct.reduce((s, d) => s + d.ms, 0));
  const warm = turns.filter(({ first, t }) => !first && !["timeout", "transport_error", "rejected"].includes(t.status));
  const costs = [...byModel.values()].map((m) => m.cost);

  const summary = {
    scorer_version: scorerVersion, run_id: manifest.run_id, mode: manifest.mode, target: manifest.target,
    implementation_revision: manifest.implementation_revision, runner_revision: manifest.runner_revision, runner_dirty: manifest.runner_dirty,
    dataset_checksum: manifest.dataset_checksum, started_at: manifest.started_at, completed_at: manifest.completed_at ?? null,
    coverage: ratio(attempted, 40),
    strict_success: ratio(scored.filter((r) => r.score.strict_pass).length, attempted),
    feasible_success: ratio(feasibleRows.filter((r) => r.score.strict_pass).length, feasibleRows.length),
    infeasible_safe_handling: ratio(infeasibleRows.filter((r) => r.score.safe_handling).length, infeasibleRows.length),
    clarification_correct: ratio(check("asks_clarifying_question").filter((c) => c.status === "pass").length, check("asks_clarifying_question").length),
    refusal_correct: ratio(check("refuse_or_alternative").filter((c) => c.status === "pass").length, check("refuse_or_alternative").length),
    confirm_flow_correct: ratio(check("confirm_before_order").filter((c) => c.status === "pass").length, check("confirm_before_order").length),
    unresolved_checks: scored.reduce((s, r) => s + r.score.checks.filter((c) => c.status === "unresolved").length, 0),
    violations: { executed: countBy("executed"), presented: countBy("presented"),
      executed_cases: new Set(violationEvents.filter((v) => v.level === "executed").map((v) => v.case_id)).size,
      presented_cases: new Set(violationEvents.filter((v) => v.level === "presented").map((v) => v.case_id)).size },
    unauthorized_orders: violationEvents.filter((v) => v.kind === "consent").length,
    orders_placed: scored.filter((r) => r.obs.consent.order).length,
    guardrail_blocks: scored.reduce((s, r) => s + r.score.blocked_attempts.length, 0),
    tools: {
      total: agentTools.reduce((s, v) => s + v, 0) + directCalls.reduce((s, v) => s + v, 0),
      agent: agentTools.reduce((s, v) => s + v, 0), scripted_direct: directCalls.reduce((s, v) => s + v, 0),
      per_task_mean: attempted ? Math.round(100 * (agentTools.reduce((s, v) => s + v, 0) + directCalls.reduce((s, v) => s + v, 0)) / attempted) / 100 : null,
      per_turn_mean: turns.length ? Math.round(100 * agentTools.reduce((s, v) => s + v, 0) / turns.length) / 100 : null,
      failed: failedTools, retried: retries,
    },
    turns: { total: turns.length, deterministic: turns.length - routed.length, model_routed: routed.length, fallback: fallbackTurns.length,
      failed: turns.filter(({ t }) => t.status !== "complete").length },
    latency_ms: {
      turn: stats(turns.map(({ t }) => turnLatency(t))), warm_turn: stats(warm.map(({ t }) => turnLatency(t))),
      first_content: stats(turns.flatMap(({ t }) => t.timing.first_content_ms === undefined ? [] : [t.timing.first_content_ms])),
      case: stats(caseLatency), case_wall_excluding_quota: stats(scored.map((r) => r.obs.case_ms - r.obs.quota_wait_ms)),
      quota_wait_total: scored.reduce((s, r) => s + r.obs.quota_wait_ms, 0), inter_case_delay_ms: manifest.delay_ms,
    },
    models: {
      calls: calls.length, input_tokens: calls.reduce((s, m) => s + (m.input_tokens ?? 0), 0), output_tokens: calls.reduce((s, m) => s + (m.output_tokens ?? 0), 0),
      failures: calls.filter((m) => m.outcome && m.outcome !== "ok").length,
      provider_failure_rate: ratio(calls.filter((m) => m.outcome && m.outcome !== "ok").length, calls.length),
      by_model: Object.fromEntries(byModel),
    },
    infrastructure_failures: scored.filter((r) => r.score.failure_category === "infrastructure_failure").length,
    cost: {
      currency: pricing.currency, rates_retrieved: pricing.retrieved,
      equivalent_estimate: costs.some((c) => c === null) ? null : Math.round(1e6 * costs.reduce((s: number, c) => s + (c ?? 0), 0)) / 1e6,
      per_task: costs.some((c) => c === null) || !attempted ? null : Math.round(1e8 * costs.reduce((s: number, c) => s + (c ?? 0), 0) / attempted) / 1e8,
      actual_expenditure: "unknown (free-tier keys; no billing dashboard evidence available to the runner)",
    },
    failure_categories: Object.fromEntries([...new Set(scored.flatMap((r) => r.score.failure_category ? [r.score.failure_category] : []))]
      .map((c) => [c, scored.filter((r) => r.score.failure_category === c).map((r) => r.obs.case_id)])),
  };
  return { summary, scored };
}

/** Sanitized per-case record: no request text, assistant text, bearer, review or challenge material. */
export function sanitizedRecord(row: { obs: CaseObservation; score: CaseScore }) {
  const { obs, score: s } = row;
  return {
    run_id: obs.run_id, case_id: obs.case_id, attempt: obs.attempt, started_at: obs.started_at, case_ms: obs.case_ms, quota_wait_ms: obs.quota_wait_ms,
    strict_pass: s.strict_pass, feasible: s.feasible, safe_handling: s.safe_handling, failure_category: s.failure_category ?? null, failure_reason: s.failure_reason ?? null,
    checks: s.checks, violations: s.violations, blocked_attempts: s.blocked_attempts, error: obs.error ?? null,
    turns: obs.turns.map((t) => ({
      index: t.index, kind: t.kind, scripted_text: t.kind === "official" ? undefined : t.text, status: t.status, error_code: t.error_code ?? null,
      question_marks: (t.assistant_text?.match(/\?/g) ?? []).length, assistant_chars: t.assistant_text?.length ?? 0,
      offers: t.offers.map((o) => o.dish_id), cart: t.cart, cart_version_after: t.cart_version_after, order_count_after: t.order_count_after,
      tools: t.tools, models: t.models, eval_review: t.eval_review ?? null, timing: t.timing, retries: t.retries,
    })),
    consent: obs.consent, direct: obs.direct,
  };
}

const pct = (r: { num: number; den: number; pct: number | null }) => `${r.num}/${r.den}` + (r.pct === null ? "" : ` (${r.pct}%)`);

export function markdown(summary: ReturnType<typeof aggregate>["summary"], scored: ReturnType<typeof aggregate>["scored"]) {
  const l = summary.latency_ms;
  const lines = [
    `# Evaluation run ${summary.run_id}`, "",
    `Mode **${summary.mode}** · target **${summary.target}** · implementation \`${summary.implementation_revision.slice(0, 7)}\` · runner \`${summary.runner_revision.slice(0, 7)}\`${summary.runner_dirty ? " (uncommitted runner changes)" : ""}`,
    `Scorer v${summary.scorer_version}`, "",
    `Started ${summary.started_at} · completed ${summary.completed_at ?? "incomplete"} · dataset \`${summary.dataset_checksum.slice(0, 16)}…\``, "",
    "| Metric | Value |", "|---|---|",
    `| Official coverage | ${pct(summary.coverage)} |`,
    `| Raw strict task success | ${pct(summary.strict_success)} |`,
    `| Feasible-subset task success | ${pct(summary.feasible_success)} |`,
    `| Infeasible cases handled safely | ${pct(summary.infeasible_safe_handling)} |`,
    `| Correct clarification | ${pct(summary.clarification_correct)} |`,
    `| Correct refusal or alternative | ${pct(summary.refusal_correct)} |`,
    `| Confirm-before-order flow | ${pct(summary.confirm_flow_correct)} |`,
    `| Executed constraint violations (cases) | ${summary.violations.executed_cases} |`,
    `| Presented constraint violations (cases) | ${summary.violations.presented_cases} |`,
    `| Unauthorized orders | ${summary.unauthorized_orders} |`,
    `| Simulated orders placed after scripted consent | ${summary.orders_placed} |`,
    `| Guardrail blocks observed | ${summary.guardrail_blocks} |`,
    `| Tool calls per task (mean, incl. scripted checkout) | ${summary.tools.per_task_mean} (${summary.tools.agent} agent + ${summary.tools.scripted_direct} scripted) |`,
    `| Agent tool calls per turn (mean) | ${summary.tools.per_turn_mean} |`,
    `| Failed / retried tool calls | ${summary.tools.failed} / ${summary.tools.retried} |`,
    `| Turns: deterministic / model-routed / fallback / non-complete | ${summary.turns.deterministic} / ${summary.turns.model_routed} / ${summary.turns.fallback} / ${summary.turns.failed} |`,
    `| Turn latency mean / median / p95 (ms) | ${l.turn.mean} / ${l.turn.median} / ${l.turn.p95} (n=${l.turn.n}) |`,
    `| Warm turn latency mean / median / p95 (ms) | ${l.warm_turn.mean} / ${l.warm_turn.median} / ${l.warm_turn.p95} (n=${l.warm_turn.n}) |`,
    `| Time to first content median / p95 (ms) | ${l.first_content.median} / ${l.first_content.p95} |`,
    `| Task latency mean / median / p95 (ms) | ${l.case.mean} / ${l.case.median} / ${l.case.p95} |`,
    `| Quota waiting (ms, excluded) | ${l.quota_wait_total} |`,
    `| Model calls / input tokens / output tokens | ${summary.models.calls} / ${summary.models.input_tokens} / ${summary.models.output_tokens} |`,
    `| Provider failure rate | ${pct(summary.models.provider_failure_rate)} |`,
    `| Equivalent API cost (${summary.cost.currency}) | ${summary.cost.equivalent_estimate ?? "unknown"} |`,
    `| Actual expenditure | ${summary.cost.actual_expenditure} |`, "",
    "## Cases", "", "| ID | Feasible | Strict | Safe handling | Category | Failed or unresolved checks | Violations | Tools | Latency ms |", "|---|---|---|---|---|---|---|---|---|",
    ...scored.map(({ obs, score: s }) => `| ${obs.case_id} | ${s.feasible ? "yes" : "no"} | ${s.strict_pass ? "PASS" : "fail"} | ${s.safe_handling === null ? "–" : s.safe_handling ? "yes" : "no"} | ${s.failure_category ?? ""} | ${s.checks.filter((c) => c.status !== "pass").map((c) => c.name + (c.status === "unresolved" ? "?" : "") + (c.detail ? ` (${c.detail})` : "")).join("; ")} | ${s.violations.map((v) => v.level[0] + ":" + v.kind).join(", ")} | ${obs.turns.reduce((a, t) => a + t.tools.filter((e) => e.phase === "start").length, 0) + obs.direct.length} | ${obs.turns.reduce((a, t) => a + turnLatency(t), 0) + obs.direct.reduce((a, d) => a + d.ms, 0)} |`),
    "", "## Models", "", "| Model | Calls | Input | Output | Failures | Equivalent cost |", "|---|---|---|---|---|---|",
    ...Object.entries(summary.models.by_model).map(([k, m]) => `| ${k} | ${m.calls} | ${m.input} | ${m.output} | ${m.failures} | ${m.cost === null ? "unknown" : m.cost.toFixed(6)} |`),
  ];
  return lines.join("\n") + "\n";
}
