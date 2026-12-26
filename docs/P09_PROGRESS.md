# P09 · Evaluation, failure repair and final report — execution record

Durable chronology for P09. Resume from **Exact next action** after any interruption.

## Status

| Milestone | Status |
|---|---|
| Preliminary P08.3 follow-up | partly done (session finding recorded; meal-window, fallback and latency checks scheduled inside P09.3/P09.4) |
| P09.1 Evaluation framework | complete (local commit below) |
| P09.2 Official live benchmark | next |
| P09.3 Failure analysis and improvement | not started |
| P09.4 Supplementary evaluation and final report | not started |

**Baseline.** Local main `be0298a` (docs) over production implementation `2d9af72`. Production https://twiggy-genie-seven-xi.vercel.app, five optional flags enabled. Untracked owner file `docs/P07.9.1_initial.md` preserved.

**Exact next action.** Commit P09.1, run the committed-runner fixture baseline `p09-fixture-001`, then a 3-case hosted live preflight `p09-live-preflight-1`, then the hosted baseline `p09-live-baseline-1` (all 40).

## Chronology

- 2026-12-26 18:17 UTC — Read AGENTS.md, progress.md (P07.6–P08.3), problem statement, dataset README, all 40 intents, IMPLEMENTATION_PLAN.md evaluation section and the pilot. Local PostgreSQL containers: `twiggy_test` (55432) and `twiggy_dev` (55433).
- P08.3 session follow-up — The exposed cookie belonged to a disposable account created by `reports/p083/common.mjs` with a random UUID email and password that were never persisted, and the value itself is not on disk. The session cannot be identified safely, so it was not revoked. It cannot be extended without use and expires at Better Auth's 7-day limit (`src/server/auth.ts`, `expiresIn` 604,800 s), i.e. by 2027-01-02. Prevention: the P09 runner never prints headers, bearers, cookies, confirmation IDs or challenges, error output is limited to messages, and sanitized exports omit all of them.
- P09.1 dataset audit — 120 restaurants, 3,000 dishes on 46 bases (230 names), 6 cities, 9 closed, 8 injected descriptions, price ₹92–₹706. Feasibility frozen in `evaluation/feasibility.v1.json`: 34 feasible, 6 infeasible (5, 6, 15, 20, 29, 34). New finding beyond the plan: Mumbai (20) and Hyderabad (34) have no desserts; Hyderabad has no Chinese (10) or egg fried rice (40). All Chinese dishes declare soy, all prawn curry shellfish, all egg fried rice egg.
- P09.1 framework — `scripts/eval.ts` CLI over `scripts/evaluation/` (dataset, oracle, feasibility, runner, scorer, report, pricing). Pilot helpers `scripts/pilot-evidence.ts` and their test were superseded and removed. 23 scorer tests on a synthetic catalogue, positive and deliberately wrong outcomes.
- Fixture validation — local dev server on `twiggy_test`, `LLM_PROVIDER=fixture`, five flags on, port 3100 (launcher in session scratchpad). Smoke `smoke-fixture-1` (1, 3, 4) passed; case 1 placed one simulated order only after scripted consent. Full run `dev-fixture-all-1` on the uncommitted runner: 21/40 before corrections. Transcript review found four evaluator defects (see EVALUATION.md §Framework validation: "nothing fits" wording, arbitrary-list false passes on 19/26/33, case 6 `no_allergen` exercisability, category/dish checks on missing inventory). Offline re-score after corrections: 18/40 strict, 18/34 feasible, 4/6 infeasible handled safely, 0 violations, 0 unauthorized orders. The run is a framework-validation artefact, not a baseline.
- Checks — lint, typecheck, `vitest run tests/unit tests/bootstrap` 263 passed, feasibility `--check` matched.
- Pricing (USD, 2026-12-26): Gemini 3.5 Flash-Lite $0.30 in / $2.50 out per 1M (ai.google.dev pricing). Groq GPT-OSS-20B $0.17/$0.36 and 120B $0.33/$0.71 per model pages; an older Groq listing shows lower rates.

## Findings

| ID | Finding | Disposition |
|---|---|---|
| P9-F01 | Exposed synthetic session from P08.3 cannot be identified (random credentials never stored). | Recorded; expires by 2027-01-02. Runner output redaction in place. |
| P9-F02 | Cases 20 and 34 are infeasible (no desserts in Mumbai/Hyderabad). | Added to infeasible set before benchmarking. |
| P9-E01–E04 | Four evaluator defects found in fixture validation. | Fixed with tests before any live run. |

## Evaluation runs

| Run ID | Mode | Target | Revision | Cases | Result |
|---|---|---|---|---|---|
| smoke-fixture-1 | fixture | local | be0298a + uncommitted runner | 1, 3, 4 | 3/3 (framework smoke) |
| dev-fixture-all-1 | fixture | local | be0298a + uncommitted runner | 40 | 18/40 after offline re-score (validation only) |

## Local commits

| Commit | Summary |
|---|---|
