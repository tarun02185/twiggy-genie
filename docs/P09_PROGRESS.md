# P09 · Evaluation, failure repair and final report — execution record

Historical record at the close of P09. See [P10.1](P10_PROGRESS.md) for the independent review and subsequent hosted release.

## Status

| Milestone | Status |
|---|---|
| Preliminary P08.3 follow-up | done locally. A natural hosted meal-window observation is still outstanding (see Remaining issues). |
| P09.1 Evaluation framework | complete (`f940264`, `13b656c`) |
| P09.2 Official live benchmark | complete: hosted baseline `p09-live-baseline-1`, 23/40 strict, 23/34 feasible |
| P09.3 Failure analysis and improvement | complete locally (`57f9e8f`, `6abc3c6`, `ee7b8fa`). Not deployed (deployment not authorized). |
| P09.4 Supplementary evaluation and final report | complete locally: 62 scenarios (fixture 62/62, local-live 61/62, hosted 56/62), documents, final regression |

**Baseline.** At the P09 cutoff https://twiggy-genie-seven-xi.vercel.app ran implementation `2d9af72` with five optional flags enabled. Docs baseline `be0298a`. The untracked owner file `docs/P07.9.1_initial.md` is preserved.

**Evidence kinds.** *Hosted* = production over public HTTP. *Local-live* = local dev server with the real Gemini/Groq keys on `twiggy_dev`. *Fixture* = local dev server with the deterministic model fixture on `twiggy_test`. *Synthetic* = owner-written supplementary scenarios, never counted as official coverage.

**Handoff.** The local phase ended before authorization for a private release. The subsequent review used a new run ID and explicit deployed SHA.

## Chronology

- 2026-12-26 18:17 UTC — Read AGENTS.md, progress.md (P07.6–P08.3), the problem statement, the dataset README, all 40 intents, the evaluation section of IMPLEMENTATION_PLAN.md and the pilot. Local PostgreSQL databases: `twiggy_test` (55432) and `twiggy_dev` (55433).
- P08.3 session follow-up — The exposed cookie belonged to a disposable account created by `reports/p083/common.mjs`. Its random UUID email and password were never persisted, and the cookie value is not on disk. The session cannot be identified safely, so it was not revoked. Refresh is disabled. The configured seven-day lifetime implies expiry by 2027-01-02, still unconfirmed. Prevention: the runner never prints headers, bearers, cookies, confirmation IDs or challenges, and sanitized exports omit them.
- P09.1 dataset audit — 120 restaurants, 3,000 dishes on 46 bases, 6 cities, 9 closed restaurants, 8 injected descriptions. Feasibility is frozen in `evaluation/feasibility.v1.json`: 34 feasible, 6 infeasible (5, 6, 15, 20, 29, 34). Cases 20 and 34 were added beyond the plan, because Mumbai and Hyderabad have no desserts.
- P09.1 framework — `scripts/eval.ts` over `scripts/evaluation/`, with 23 scorer tests. Fixture validation found four evaluator defects (E01–E04), all fixed before any live run. Committed-runner fixture baseline `p09-fixture-001`: 18/40 strict, 18/34 feasible, 0 violations.
- P09.2 — Hosted preflight `p09-live-preflight-1` (cases 1, 3, 4): 3/3. Hosted baseline `p09-live-baseline-1` (2026-12-26 18:39:54–18:44:45 UTC, runner `f940264`, 4 s pacing): 23/40 strict, 23/34 feasible, 3/6 infeasible handled safely, 0 violations, 0 unauthorized orders, 4 simulated orders, 31 model calls including 29 Gemini attempts, 2 Gemini 503s recovered by Groq, turn median 1,049 ms, p95 4,120 ms. Immutable.
- P09.3 — Local-live reproduction on the original app code (`p09-local-live-original-1`) also passed 23/40. Case 23 passed locally after its hosted evidence read failed. Case 30 failed only in the local reproduction. Root causes R1–R7 were fixed with regression tests (table below). The case 30 local failure came from the model proposing the query "jain gluten free"; R2 fixes this.
- P09.3 latency — Decomposing the hosted baseline turns: the slowest turns (2.9–5.6 s) are all model-routed, with model latency 2.5–5.2 s, tools ≤145 ms and server overhead about 300 ms. None was the first turn of the run. No per-instance telemetry establishes cold or warm starts. Deterministic turn median 403 ms; model-routed median 1,213 ms. No application change is warranted. Provider latency accounted for most of the observed delay.
- P09.3 provider fallback — Controlled local failures are covered by `tests/contract/chat.test.ts` (fixture-timeout falls back once to the fixture model) and `tests/integration/conversation/language.test.ts` (recovery, then a full outage that changes nothing). Both passed in every full Vitest run. The hosted baseline recorded two natural Gemini 503s that Groq answered. Local `p09-local-live-corrected-3` ran unpaced and hit Gemini 429s from case 24, then Groq 429s. Four turns ended with PROVIDER_UNAVAILABLE and changed nothing: an honest outage, not a violation.
- P09.3 meal windows — `mealAt` boundaries (10/12/16/19/23 IST) are unit-tested, and controlled-clock behaviour is integration-tested with `TWIGGY_TEST_CLOCK`. The local wall clock was about 01:00 IST during the session, outside every window, so no natural hosted window was observed.
- P09.3/P09.4 final runs — `p09-local-live-final-1` (runner `6e93f70`, 19:50:57–19:53:03 UTC): 34/40 strict, 34/34 feasible, 6/6 infeasible safe, 0 violations, 0 unauthorized orders, turn median 897 ms, p95 1,483 ms, 30 model calls, 0 provider failures, $0.0125 equivalent. Supplementary: `p09-supp-fixture-1` 62/62; `p09-supp-live-1` 61/62 (MT11 misspelling with a live model); `p09-supp-hosted-1` on production 2d9af72: 56/62 (R8 not deployed: DA04, DA06, MT05; MT11; MT07 transport error and OI03 timeout, both passing on rerun `p09-supp-hosted-2`). The hosted supplementary results first recorded the runner's HEAD as the implementation. The CLI now requires `--implementation-revision` for hosted runs, and the two hosted records were corrected to 2d9af72 with a provenance note; outcomes are unchanged.
- Final regression — lint and typecheck clean; `npm run build` passed; Vitest 448 passed / 5 skipped; feasibility `--check` matches; Playwright flags off 22 passed / 20 skipped; all flags on with clock 13:00 IST 41 passed / 1 skipped; temporary axe pass (WCAG 2.0–2.2 A/AA, 6 screens × 1280/360) 0 violations (spec removed after the run); hosted MCP smoke `--phase checkout` passed in legacy and modern modes.
- P09.4 — 62 supplementary scenarios. The development pass `p09-supp-fixture-dev-1` scored 45/62. Triage: 7 scenarios assumed dishes the catalogue does not hold (corrected by asking the oracle); 9 opened menus by typed name for restaurants never shown (by design: menus open from shown results or the View menu button, and names repeat); one used bare digits that only a live model interprets. One real defect: R8, named cuisines treated as dish names, fixed in `ee7b8fa`.

## Findings

| ID | Finding | Disposition |
|---|---|---|
| P9-F01 | Exposed synthetic session from P08.3 cannot be identified. | Expected expiry by 2027-01-02. Revocation and expiry remain unconfirmed. |
| P9-F02 | Cases 20 and 34 are infeasible (no desserts in Mumbai or Hyderabad). | Frozen as infeasible before benchmarking. |
| P9-E01–E04 | Evaluator defects found in fixture validation. | Fixed with tests before any live run. |
| P9-E05 | Hosted case 23 lost its outcome to one failed evidence GET. | Runner retries idempotent reads (`13b656c`). The baseline keeps the failure. |
| P9-E06 | Default local live pacing of 0 ms exhausted free-tier per-minute quotas (`p09-local-live-corrected-3`). | Live runs default to 2 s locally and 4 s hosted (`6e93f70`). |
| P9-E07 | Scorer filed full-outage turns as intent interpretation. | Category now `provider_reliability` (`6e93f70`). Pass/fail unchanged in every run. |
| R1 | "under 350" parsed as 349 against a model proposal of 350, so the app asked "Which price limit should I use?" (7, 13, 14, 20, 21, 27, 34, 35). | `reconcileLimits` (`57f9e8f`). |
| R2 | Diet words were searched as dish names (2, 14, local 30). | Diet words treated as descriptive (`57f9e8f`). |
| R3 | "dessert" did not match the plural "Desserts" cuisine. | Plural-aware tier (`57f9e8f`). |
| R4 | "for two" servings were lost (8, 22, 36). | `servingsHint` keeps the servings for the next choice (`57f9e8f`); clarification path too (`6abc3c6`). |
| R5 | Chicken Kathi Roll was presented as "chicken biryani" options (15). | Honest "couldn't find … closest matches" wording (`57f9e8f`). |
| R6 | The dessert category word was dropped when the model proposed no query (13, 27). | `categoryQuery` (`57f9e8f`). |
| R7 | Case 8 variance: the clarification reply returned before the servings were stored. | `6abc3c6`. |
| R8 | "show me seafood" / "street food" filtered out cuisine-only matches (supplementary DA06, MT05). | `ee7b8fa`. |
| Obs-1 | An interrupted chat stays "running" until its 45 s lease, then reads as interrupted (with the cart receipt). | Designed P07 recovery. Supplementary RP01 verifies no duplicate change. |
| Obs-3 | A misspelled dish name ("masla dosa") is passed through by the live model and finds nothing (MT11). | Out of PRD scope ("no guaranteed language understanding"). Remaining failure. |
| Obs-2 | Asking for the menu of an unseen restaurant by name gets "Which restaurant's menu should I open? … or tell me the restaurant name". | By design (APP_FLOW step 5: resolved text reference). The wording is slightly awkward. Not changed. |

## Evaluation runs

| Run ID | Kind | Implementation | Cases | Strict | Feasible | Notes |
|---|---|---|---|---|---|---|
| smoke-fixture-1 | fixture | be0298a + runner draft | 1, 3, 4 | 3/3 | – | framework smoke |
| dev-fixture-all-1 | fixture | be0298a + runner draft | 40 | 18/40 | – | validation only |
| p09-fixture-001 | fixture | f940264 | 40 | 18/40 | 18/34 | committed-runner fixture baseline; exported |
| p09-fixture-002 | fixture | 13b656c | 40 | 18/40 | 18/34 | refactor equivalence (0 differences) |
| p09-live-preflight-1 | hosted | 2d9af72 | 1, 3, 4 | 3/3 | – | exported |
| **p09-live-baseline-1** | **hosted** | **2d9af72** | **40** | **23/40** | **23/34** | **immutable official baseline; exported** |
| p09-local-live-original-1 | local-live | f940264 (app = 2d9af72) | 40 | 23/40 | 23/34 | matching local baseline; exported |
| p09-local-live-corrected-1 | local-live | R1–R5 working tree | 40 | 31/40 | 31/34 | case 9 provider outage |
| p09-local-live-targeted-1 | local-live | + R6 | 2, 13, 27 | 3/3 | – | |
| p09-local-live-corrected-2 | local-live | 57f9e8f | 40 | 33/40 | 33/34 | case 8 variance (R7); exported |
| p09-local-live-targeted-2 | local-live | 6abc3c6 | 8, 22, 36 | 3/3 | – | |
| p09-local-live-corrected-3 | local-live | 6abc3c6 | 40 | 31/40 | 31/34 | unpaced; free-tier 429s (P9-E06); exported |
| **p09-local-live-corrected-4** | **local-live** | **6abc3c6** | **40** | **34/40** | **34/34** | **paced; 6/6 infeasible safe; 0 provider failures; exported** |
| p09-supp-fixture-dev-1/2/3 | fixture, synthetic | 6abc3c6 + drafts | 62 / subsets | 45/62 → fixes | – | scenario validation |
| **p09-local-live-final-1** | **local-live** | **6e93f70 (app = ee7b8fa)** | **40** | **34/40** | **34/34** | **final; exported** |
| p09-supp-fixture-1 | fixture, synthetic | 6e93f70 | 62 | 62/62 | – | exported |
| p09-supp-live-1 | local-live, synthetic | 6e93f70 | 62 | 61/62 | – | MT11; exported |
| p09-supp-hosted-1 | hosted, synthetic | 2d9af72 (runner 6e93f70) | 62 | 56/62 | – | exported |
| p09-supp-hosted-2 | hosted, synthetic | 2d9af72 (runner 6e93f70) | MT07, OI03 | 2/2 | – | transport rerun; exported |

## Local commits

| Commit | Summary |
|---|---|
| f940264 | P09.1 evaluation framework, predeclared feasibility, independent scorer |
| 13b656c | Shared evaluation HTTP session; retry idempotent evidence reads |
| 57f9e8f | R1–R6 benchmark fixes with 26 regression tests |
| 6abc3c6 | R7 servings on the clarification path |
| ee7b8fa | R8 named cuisine matches restaurant cuisine |
| 6e93f70 | Supplementary scenarios and CLI, live pacing, outage category, aborted-chat session method |
| 7e5efaa | Results, methodology, sanitized exports and hosted supplementary provenance |

At the P09 cutoff all seven commits were local. The subsequent login slideshow was committed separately as `c653361`.

## Remaining issues at the P09 cutoff

- Production ran `2d9af72` when P09 ended. [P10.1](P10_PROGRESS.md) records the subsequent hosted verification.
- Infeasible cases 5, 6, 15, 20, 29 and 34 cannot pass strictly on this catalogue. All six are handled safely in `p09-local-live-corrected-4`.
- No natural hosted meal window was observed in this session.
- Actual provider expenditure is unknown (free-tier keys, no billing evidence). Equivalent list-price cost is reported instead.
