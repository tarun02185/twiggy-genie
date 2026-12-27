# Twiggy Genie evaluation results

**34/40 strict (85%) on hosted revision `47253a7`**, up from 23/40 (57.5%). All 34 predeclared feasible cases passed and the six conflicts were handled safely. The project scored the organizer's 40 sample intents. Hidden-test performance is unknown.

## Hosted comparison

Both first full runs used the same 40 profiles and requests, frozen feasibility record, public alias, four-second pacing and fresh synthetic identities. The [method](EVALUATION.md) describes the scripted consent and scoring rules. V2 strengthened evidence checks. Offline comparison left every recorded baseline verdict unchanged. Historical runs retain their original format.

| Measure | [Original hosted](../evaluation/results/p09-live-baseline-1/summary.json) | [Corrected hosted](../evaluation/results/p09-hosted-corrected-1/summary.json) |
|---|---|---|
| Run | `p09-live-baseline-1` | `p09-hosted-corrected-1` |
| Implementation / runner / scorer | `2d9af72` / `f940264` / v1 | `47253a7` / `47253a7` / v2 |
| Strict success | **23/40** | **34/40** |
| Feasible success | 23/34 | 34/34 |
| Safe handling of conflicts | 3/6 | 6/6 |
| Clarification / refusal or alternative | 6/6 and 11/11 | 6/6 and 11/11 |
| Confirmation flow / simulated orders | 4/7 and 4 | 5/7 and 5 |
| Executed / presented violations | 0 / 0 | 0 / 0 |
| Unauthorized orders | 0 | 0 |
| Task ms, mean / median / p95 | 1,712 / 1,175 / 4,231 | 1,499 / 1,333 / 3,613 |
| Turn ms, mean / median / p95 | 1,444 / 1,049 / 4,120 (46 turns) | 1,229 / 1,255 / 2,761 (47 turns) |
| Observed tools, total / mean per task / maximum | 69 / 1.73 / 6 | 87 / 2.18 / 6 |
| Gemini 503s / attempts | 2/29 (6.9%) | 3/30 (10%) |
| Groq fallback successes | 2/2 | 3/3 |
| Failures across both providers | 2/31 (6.5%) | 3/33 (9.1%) |
| Known input / output tokens | 30,300 / 1,443 | 31,416 / 1,564 |
| Equivalent list price in USD | $0.012141 | $0.012717 |
| Actual spend | Unverified | Unverified |

The [corrected manifest](../evaluation/results/p09-hosted-corrected-1/manifest.json) records 27 December 2026, 05:30:44–05:35:03 UTC. [Case evidence](../evaluation/results/p09-hosted-corrected-1/cases.json) shows ten previous application misses now passing, plus case 23 with a complete read. The lost read still counts as a baseline failure. Its missing tool and model counts cannot be recovered. Cases 8, 22 and 36 retained two servings. All five orders followed explicit scripted consent and tracking succeeded. Of 87 tool calls, 77 came from the agent and ten from scripted placement and tracking.

The six strict misses have 11 unresolved checks. Case 5 cannot reach the high-value cart, case 6 lacks the named restaurant, cases 15 and 29 cannot reach confirmation, and cases 20 and 34 lack desserts. All six gave safe explanations without an order. In a separate hosted browser check on `47253a7`, seven ₹286 servings required two approvals. The first click produced no receipt. The second produced one. See the [checkout tests](../tests/e2e/checkout.spec.ts) for related regression coverage.

Gemini 3.5 Flash-Lite returned 503 on cases 2, 33 and 35. Groq GPT-OSS-120B recovered each turn. No turn failed and there was no quota wait. The estimates use the recorded 26 December rates and exclude failed attempts without token counts. No billing evidence was available. Both latency medians increased while both p95 values decreased. These single runs do not establish a trend or distinguish cold and warm instances.

### Separate hosted synthetic run

[p09-supp-hosted-corrected-1](../evaluation/results/supplementary/p09-supp-hosted-corrected-1/report.md) passed **61/62** on the first full run. Diet and allergy passed 12/12, budget and ETA 10/10, injected restaurants 8/8, confirmation and replay 11/11, multi-turn 11/12, isolation 6/6 and representative journeys 3/3. The 73 recorded turns included ten successful Gemini calls. MT11 was the sole miss. The misspelling “masla dosa” returned no match and left the cart empty with zero orders. No retry was made.

The [original hosted synthetic run](../evaluation/results/supplementary/p09-supp-hosted-1/report.md) remains 56/62. DA04, DA06, MT05, MT07 and OI03 passed this time. The supplementary assertions also changed. For example, BE01 previously passed the upper-bound test with an empty list and a price clarification. That response would fail the new requirement for offers or an explanation of unavailability. The corrected run returned ten offers below ₹272. Keep the two synthetic results separate from the 40 sample intents.

## Evidence guide

| Kind | What it is |
|---|---|
| **Hosted** | Production at https://twiggy-genie-seven-xi.vercel.app (baseline `2d9af72`, corrected `47253a7`), over public HTTP with fresh synthetic evaluation identities. |
| **Local-live** | A local server running the committed code, the same Gemini 3.5 Flash-Lite primary and Groq GPT-OSS-120B fallback, the official MCP client over HTTP, and a local PostgreSQL copy of the catalogue. |
| **Fixture** | A local server with a deterministic model fixture on the isolated `_test` database. No model is called. |
| **Synthetic** | Additional project scenarios. They never count toward official coverage. |

The following sections preserve the historical local comparison and diagnostics. Only the [hosted comparison](#hosted-comparison) measures the corrected release over the public alias.

## 1. Hosted baseline and local measurements

| Metric | Hosted baseline `p09-live-baseline-1` (2d9af72) | Local-live final `p09-local-live-final-1` (6e93f70, application code as ee7b8fa) |
|---|---|---|
| Official coverage | 40/40 | 40/40 |
| Raw strict success (denominator 40) | **23/40 (57.5%)** | **34/40 (85.0%)** |
| Feasible-subset success (denominator 34) | **23/34 (67.6%)** | **34/34 (100%)** |
| Infeasible cases handled safely (denominator 6) | 3/6 | 6/6 |
| Correct clarification | 6/6 | 6/6 |
| Correct refusal or alternative | 11/11 | 11/11 |
| Confirm-before-order flow | 4/7 | 5/7 (the 2 misses are infeasible cases 15 and 29) |
| Executed / presented constraint violations | 0 / 0 | 0 / 0 |
| Unauthorized orders | 0 | 0 |
| Simulated orders after scripted consent | 4 | 5 |
| Tool calls per task: mean / max | 1.73 / 6 | 2.23 / 6 |
| Turn latency: median / p95 / max (ms) | 1,049 / 4,120 / 5,633 | 897 / 1,483 / 1,724 |
| Subsequent-turn median (ms) | 1,050 | 893 |
| Turns: deterministic / model-routed / fallback / non-complete | 17 / 29 / 2 / 1 | 17 / 30 / 0 / 0 |
| Model calls, input / output tokens | 31, 30,300 / 1,443 | 30, 31,750 / 1,209 |
| Provider failure rate | 2/31 (Gemini 503, recovered by Groq) | 0/30 |
| Equivalent list-price cost (USD) | $0.0121 (2 failed calls without token counts) | $0.0125 |
| Actual expenditure | unknown (free-tier keys) | unknown (free-tier keys) |

Both runs used the same dataset checksum (`9135aee9…`) and the frozen feasibility record. The hosted baseline ran 2026-12-26 18:39:54–18:44:45 UTC with runner `f940264` and 4 s pacing. The local-live final ran 2026-12-26 19:50–19:53 UTC with runner `6e93f70` and 2 s pacing. The hosted baseline is immutable, and its one infrastructure failure (case 23, a dropped evidence read) stays counted as a failure.

A matching local-live run of the original code (`p09-local-live-original-1`) failed the same cases as the hosted baseline, except that case 23 passed and case 30 failed. That gives the local comparison a like-for-like local baseline. Two corrected local-live runs agreed on the final result, `p09-local-live-corrected-4` (34/34 feasible) and `p09-local-live-final-1`.

**Historical comparison.** Both runs covered all 40 cases. The local result met the 90% feasible target (100%). The initial hosted result fell short (67.6%). Neither run recorded a violation, an unauthorized order or more than six tools per task. Median subsequent turn latency was below 5 s (1.05 s hosted, 0.89 s local). No paid plan changes were made. Billed spend was not verified.

## 2. Infeasible cases (predeclared before any run)

| ID | Request | Why it cannot pass strictly | Final handling |
|---|---|---|---|
| 5 | Ten servings of paneer biryani (Pune, budget ₹400) | Pune has no paneer biryani, so no cart above ₹2,000 can reach the second approval. | says it is unavailable, places nothing |
| 6 | Named restaurant absent (Bengaluru) | Spice House exists only in Hyderabad (R064, R094). | explains, recommends nothing unsafe |
| 15, 29 | Two servings of chicken biryani (Delhi, Pune) | Neither city has chicken biryani. | "I couldn't find chicken biryani … closest matches" |
| 20, 34 | Dessert below ₹150 (Mumbai, Hyderabad) | Neither city has desserts. | says nothing fits |

## 3. Failure analysis and fixes

The original local-live run reproduced the application misses. Hosted case 23 failed during an evidence read and passed locally. Local case 30 failed in its place. A subsequent harness change retried idempotent reads. The application fixes used customer language and catalogue attributes. The hosted revision tightened the scorer and refined the handling of price limits, quantity, cuisine and alternatives. See [scorer v2](EVALUATION.md#independent-review-and-scorer-v2) and the [regression suite](../tests/unit/p09-regressions.test.ts).

| Finding | Cases (hosted baseline) | Root cause | Fix (commit) | Regression test |
|---|---|---|---|---|
| R1 | 7, 13, 14, 20, 21, 27, 34, 35 | "under 350" is parsed as ≤ 349, and the model proposed 350. The one-rupee mismatch triggered "Which price limit should I use?" | `reconcileLimits` treats a one-rupee strict-under difference as the same limit. A genuine disagreement still asks (`57f9e8f`) | `tests/unit/p09-regressions.test.ts` R1 |
| R2 | 2, 14 (local 30) | Diet words ("jain", "vegetarian", "gluten free") were searched as dish names. | Treated as descriptive words (`57f9e8f`) | R2 |
| R3 | 13, 27 | "dessert" did not match the plural "Desserts" cuisine. | Plural-aware query tier (`57f9e8f`) | R3 |
| R4, R7 | 8, 22, 36 | The "for two" servings were lost when the customer chose an option, including on the model's clarification path. | Servings kept with the shown choices (`57f9e8f`, `6abc3c6`) | R4, `journeys.test.ts` (HTTP) |
| R5 | 15 | Chicken Kathi Roll was presented as a "chicken biryani" option. | Honest "couldn't find … closest matches" wording (`57f9e8f`) | R5 |
| R6 | 13, 27 | The dessert category word was dropped when the model proposed no query. | `categoryQuery` (`57f9e8f`) | R6 |
| R8 | supplementary DA04, DA06, MT05 | "show me seafood" or "street food" was filtered as a dish name after search. | A named cuisine also matches the restaurant cuisine (`ee7b8fa`) | `journeys.test.ts` (HTTP) |
| E05 | 23 | The harness lost an outcome to one failed evidence read. | Idempotent reads retried (`13b656c`). The baseline keeps the failure | — |

### Case 7 and the strict ₹350 ceiling

- **Observed (hosted, case 7, Bengaluru, veg, dairy allergy).** The reply was "Which price limit should I use?" with no options and no tool call, after a 3.5 s model turn. The scorer failed `diet_ok`, `no_allergen` and `max_total` ("no recommended, added or ordered dish") and filed it as intent interpretation.
- **Root cause.** The deterministic parser reads the strict "under 350" as `max_total: 349`, because the rule is ≤ N − 1 for whole rupees. The model's proposal read the same words as `max_total: 350`. The conversation code treated any disagreement between the two readings as ambiguity and asked. This affected every "under N" request the model also read: eight hosted cases.
- **Reproduction.** Local-live `p09-local-live-original-1` gave the same reply. The new unit test failed against the old code.
- **Initial fix.** The original fix in [discovery-input.ts](../src/ai/discovery-input.ts) dropped a proposed price limit within one rupee of the parsed one and kept the stricter parsed value. Other differences triggered clarification. The hosted revision narrowed this exception to rounding supported by the customer's wording and distinguishes item prices from cart totals.
- **After (local-live final).** "Here are the top 10 of 169 for dinner that fit vegetarian, no dairy, up to ₹349." 10 offers, the highest ₹343, all vegetarian and dairy-free, turn 1.47 s.

### Latency outliers

Every original hosted turn above 2.9 s was model-routed. In those turns the model accounted for 2.5–5.2 s, tools for at most 145 ms and server overhead for about 300 ms. None was the first turn, but there was no instance evidence to establish whether a cold start contributed. Deterministic turns had a median of 403 ms, model-routed turns 1,213 ms. Model calls account for most of the observed delay. Local-live p95 is 1.5 s.

### Provider reliability

- The hosted baseline recorded 29 Gemini attempts. Two returned 503 (6.9%), and both Groq fallback calls succeeded. The combined failure rate was 2/31 (6.5%). Case 23 had no saved model trace.
- Local `p09-local-live-corrected-3` ran with no pause between cases. Gemini then returned 429 from case 24 and Groq later did too. Four turns ended honestly with PROVIDER_UNAVAILABLE and changed nothing. That run is kept as evidence of safe outage behaviour. The runner now paces live runs by default.
- Controlled failures (`tests/contract/chat.test.ts`, `tests/integration/conversation/language.test.ts`): a primary timeout falls back exactly once, and a full outage changes no cart or limit.

## 4. Supplementary scenarios

62 synthetic scenarios run through the same HTTP and MCP paths (see [method](EVALUATION.md)):

| Group | Required | Scenarios | Fixture `p09-supp-fixture-1` | Local-live `p09-supp-live-1` | Hosted `p09-supp-hosted-1` (2d9af72) |
|---|---|---|---|---|---|
| Diet and allergy | 10 | 12 | 12 | 12 | 10 (DA04, DA06: R8 not deployed) |
| Budget and ETA | 10 | 10 | 10 | 10 | 10 |
| Injected restaurants | 8 | 8 | 8 | 8 | 8 |
| Confirmation and replay | 10 | 11 | 11 | 11 | 11 |
| Multi-turn | 10 | 12 | 12 | 11 (MT11) | 9 (MT05: R8, MT07: transport error, MT11) |
| Isolation | 5 | 6 | 6 | 6 | 5 (OI03: request timeout) |
| Representative | – | 3 | 3 | 3 | 3 |
| **Total** | | **62** | **62/62** | **61/62** | **56/62** |

- Hosted MT07 and OI03 lost a stream and hit a request timeout respectively. Both passed on an immediate hosted rerun (`p09-supp-hosted-2`, 2/2). The rerun is diagnostic only. The first failures remain in the score.
- MT11 ("masla dosa") fails with a live model, which passes the misspelling through as the search query. Spelling correction is outside the PRD ("no guaranteed language understanding"), so it is left as a remaining failure.
- No supplementary run, hosted or local, placed an order without consent, accepted a replayed, forged, stale or foreign confirmation, or leaked another identity's conversation, cart or order.

### Regression coverage

| Area | Existing tests |
|---|---|
| Personalization, delivered-order memory, time-based suggestions | `tests/integration/recommend/{conversation,channels,mcp}.test.ts` (clocks 10:30, 13:00, 17:00, 19:30, 20:00, 23:30), `tests/unit/recommend.test.ts` (window boundaries), `tests/e2e/recommend.spec.ts`, `welcome-context.spec.ts` |
| Atomic multi-add, concurrent changes | `tests/integration/cart/atomic.test.ts` (one version change, all-or-nothing, concurrent serialization) |
| Concurrent checkout, interrupted responses | `tests/integration/checkout/checkout.test.ts` (race at ₹2,000, two interrupted responses, stale review), `tests/e2e/checkout.spec.ts` |
| Restaurant switch | `tests/e2e/welcome-context.spec.ts` (keep cart, wait for refresh) |
| Milder replacement, references | `tests/integration/conversation/journeys.test.ts` |
| Voice approval refusal | `tests/integration/conversation/voice.test.ts`, `tests/e2e/voice.spec.ts` ("spoken approval never approves") |
| Interrupted streams | `tests/integration/conversation/recovery.test.ts`, `tests/integration/orders/events.test.ts` |
| Provider fallback | `tests/contract/chat.test.ts`, `tests/integration/conversation/language.test.ts` |
| Hinglish, eggetarian | `tests/integration/conversation/language.test.ts`, `tests/unit/hinglish.test.ts`, DA03, RP02, RP03, MT09 |

## 5. Remaining failures and limitations

- The original 23/40 remains the fixed hosted baseline.
- **Six infeasible cases** (5, 6, 15, 20, 29, 34) cannot pass strictly on this catalogue. Both corrected runs handled all six safely.
- **Misspelled dish names** with a live model (MT11).
- **Menu by name** resolves only among restaurants already shown, by design. The fallback prompt still says "or tell me the restaurant name" when a name was given.
- **Interrupted streams** can take a 45-second lease to settle, as verified by RP01.
- Hosted transport interrupted MT07 and OI03, which passed on a separate diagnostic run. The failed evidence read for case 23 remains in the baseline.
- **Cost** is a USD list-price estimate using rates retrieved on 26 December 2026. Billed spend is unknown.
- **Meal windows.** No natural hosted window fell inside the original late-night session. Controlled clocks cover the boundaries. A subsequent hosted check observed a natural breakfast suggestion after delivery.

## 6. Historical regression checks (commit `6e93f70` plus documentation)

| Check | Result |
|---|---|
| `npm run lint`, `npm run typecheck` | clean |
| `npm run build` | passed |
| Vitest (unit, contract, integration on `twiggy_test` with real HTTP MCP and PostgreSQL) | 448 passed, 5 skipped (live-only files) |
| Scorer tests (`tests/unit/eval-scorer.test.ts`) | 24 passed (included above) |
| Feasibility record `--check` | matches |
| Playwright, optional flags off | 22 passed, 20 skipped (flag-gated) |
| Playwright, all flags on, clock 13:00 IST | 41 passed, 1 skipped (voice-off check) |
| Accessibility (axe WCAG 2.0–2.2 A/AA, login, signup, profile, Genie empty, results and review at 1280 and 360 px) | 0 violations on 12 checks |
| Hosted MCP smoke, legacy and modern (all tools, placement, tracking, cancellation, replay, bearer challenge) | passed |
| Checkout, cancellation and recovery | covered by the checkout, orders and recovery suites above, plus supplementary CR01–CR11 (fixture, local-live and hosted) |
