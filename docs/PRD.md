# Twiggy Genie | Product requirements

**01 / 06 · P07.10 · Product baseline through P07.9.1**

A customer can find food, edit one shared basket, review the exact total and authorize a simulated order from Genie or a personal MCP client. The catalogue covers 120 restaurants and 3,000 dishes in six Indian cities. The app does not charge anyone or arrange real delivery.

| Read next | What it answers |
|---|---|
| [App flow](APP_FLOW.md) | How do users enter, decide, decline, resume or recover? |
| [UI and UX](UI_UX_DESIGN.md) | What renders today, which actions are wired and what remains for P08? |
| [Technical requirements](TRD.md) | How do MCP, model routing, policy, memory, speech and tracking work? |
| [Backend schema](BACKEND_SCHEMA.md) | What persists, what can callers send and what does each route return? |
| [Implementation plan](IMPLEMENTATION_PLAN.md) | What shipped, what evidence exists and which gates remain? |

## Product promise

Customers should be able to ask in their own words, compare actual eligible offers and change their mind without losing prior restrictions. The assistant can prepare an order. The customer decides whether to place it. A failed change must explain what happened and leave a way to inspect the cart or order.

**Baseline.** The [hosted application](https://twiggy-genie-seven-xi.vercel.app) was verified at `cd0dfd1`. `4f8ba9a` recorded the handoff. These documents describe that release. **Implemented** means supported by source. **Verified** means the named checks were recorded, with local, fixture and hosted evidence distinguished in the [plan](IMPLEMENTATION_PLAN.md#evidence). **Partial** identifies a remaining gap. **Pending** is planned work. **Deferred** has no current implementation commitment.

### People and jobs

- A signed-in diner saves delivery details and restrictions, asks for options in English or Roman-script Hinglish, chooses by name, position or card and reviews an exact basket. Optional voice creates an editable draft. Delivered history can inform future suggestions.
- A personal assistant user connects a revocable token to a Streamable HTTP client, edits the same cart and approves each purchase on the signed-in site. The issuing client finishes placement.
- An evaluator creates a fresh simulated identity without signup, tests the public bearer contract and checks outcomes without access to other customers. Evaluation has a separate consent contract and baseline ranking.

## Requirements and acceptance

The supplied Twiggy Genie Hackathon PS controls the mandatory requirements, good-to-haves, bonuses and scoring. The public endpoint, eight tool names, per-user bearer and evaluation token exchange are fixed. Ranking weights, three extra edit tools, time windows, simulator speed and provider choices are implementation decisions. The following table maps the original acceptance IDs to current coverage.

| ID and rubric | Implemented behaviour or remaining gate | Status and relevant path |
|---|---|---|
| M1.1–2 · Auth and data model · 10 | Email signup/login, automatic session, onboarding, profile revision, city, street address, optional coordinates, four diets, allergens and optional budget. Owner-isolated conversations, cart, credentials, previews and orders. Fresh identity for every valid A04. | Implemented. Hosted account and personal-token journeys, local isolation tests. F01, F07–08. |
| M2.1–3 · Commerce · 15 | Same-dish filtering, ETA from preparation and travel, menus, one-restaurant versioned edits, atomic multi-add and swap, closed-store rejection, five delivery states and early cancellation. | Implemented. HTTP commerce, hosted cart and lifecycle checks. F02–03, F06. |
| M3.1–2 · MCP · 20 | Typed Streamable HTTP at `/mcp`. Eight required tools plus quantity, removal and swap. Placement requires a valid unexpired bound preview. | Implemented. Both SDK protocol modes on release, Inspector on earlier milestones. Repeat independent client check for release. F04, F07–08. |
| M4.1–2 · Genie · 20 | Durable multi-turn ordering, one focused question for ambiguities, contextual edits and separate review and consent. Same HTTP MCP tools as external clients. | Implemented journeys verified locally and on hosted samples. Open-language quality still requires P09. F02–05, F09. |
| M5.1–2 · Guardrails · 15 | Deterministic diet, allergen, amount, ETA, ownership and confirmation checks. Untrusted descriptions isolated. One grant through ₹2,000, two above. | Implemented. Negative and race tests, hosted high-value checkout. Hidden cases unknown. F03–05. |
| M6.1 · Evals · 10 | At least 25 distinct original intents end to end, target all 40. Report task success, constraint violations, average tool calls, latency and cost in README. | **Partial**. Six-case pilot only. Latest local fixture result 4/6. Cases 5 and 6 remain strict failures. P09 pending. |
| E1 · Engineering · 10 | Deployed app, post-unlock repository, lockfile, checks, public access, README and ARCHITECTURE.md. | **Partial**. Hosting verified. Repository remains private by owner decision. Release documentation and submission pending P10. |
| G1 · Stream and trace | Live tool activity, saved replies and a server-backed cart. | Implemented. SSE progress and a completed text delta. Small-screen access and accessibility work pending P08. |
| G2 · Preference memory | Owner-delivered history shared across customer channels, reasons and verified recall without automatic purchase. | Implemented behind a flag. Hosted fresh-chat recall verified. |
| G3 · Tracking | In-chat receipts and order page stream status with manual fallback. | Implemented behind a flag. Hosted progression to delivery verified. |
| Bonus · Hinglish, voice and time hints | Mixed-language conversation, speech input and output and automatic India-time recommendations. | Enabled on verified release. Hosted language, time and synthetic speech checks. Real microphone and device coverage partial. |

The base rubric totals 100. The brief allows up to 30 bonus points without an itemized split and mentions 15 hidden tasks. No score or hidden-test pass is claimed. Bonus features are named here because numbering differed between historical plans.

## User stories

| ID | Story | Successful path | Failure or recovery |
|---|---|---|---|
| US01 | As a customer, I want to save my profile, so that I can avoid repeating restrictions. | Save and reopen the profile. | Unsupported allergens are rejected on save. |
| US02 | As a diner, I want to compare options, so that I can choose within my deadline. | Compare actual prices, ratings and ETAs with reasons. | State the limiting factor and ask which flexible preference to change. |
| US03 | As a returning user, I want to change “that dosa”, so that I can finish an interrupted order. | Restore the last unique reference, quantity and active constraints. | Two plausible dishes trigger one question. |
| US04 | As a diner, I want to replace a dish, so that I can keep the rest of my cart. | One validated swap changes one cart version. | A failed replacement preserves all previous lines. |
| US05 | As a customer, I want to review my total, so that I decide when an order is placed. | A current preview leads to exactly one order. | A price change or a cart edit in another tab forces a new review. |
| US06 | As an assistant user, I want to approve an external request, so that my token cannot order by itself. | Approve the pending purchase in the signed-in site and finish through MCP. | A revoked token or wrong account blocks approval. A link alone grants no authority. |
| US07 | As a customer, I want to track or cancel, so that I know the current outcome. | Cancel before preparation or watch progress. | A late cancellation is rejected and status is rechecked. |
| US08 | As an evaluator, I want isolated runs, so that results are auditable. | Replay specified samples under fresh identities. | Log an ambiguous or impossible fixture and count failures transparently. |

## Product decisions and limits

- A new chat resets conversational references and retains the shared basket. Separate saved profile, active chat, persisted cart limits and one-time conditions. Chat can narrow safety requirements. Only Profile can change saved restrictions. Never suggest bypassing an allergy to obtain a match.
- Browse, compare, refine, page, return to an earlier list and request exact reorders. Soft preferences affect ordering only. Prices, quantities and identifiers come from verified offers. A different restaurant requires explicit replacement of the old cart. Independent edits may require separate messages.
- Example journey with Bengaluru city estimates, vegetarian diet and peanut exclusion. D2114 is a plausible spicy match at ₹272 and 19 minutes. Two would cost ₹544. A ₹500 saved ceiling blocks that edit even if a chat cap is raised. Keep the original, choose cheaper food or edit Profile. A single eligible item still needs a fresh review and explicit approval.
- Genie and personal clients require a signed-in customer for purchase approval. Evaluation credentials represent isolated simulated owners whose clients assert consent. Neither a model response nor a voice transcript can grant a Genie order.
- No live traffic, geocoding, cross-contamination information, stock feed or guaranteed language understanding. Duplicate names occur. Menu metadata is declarative. The accelerated timeline is separate from the quoted ETA.
- No payments, taxes, delivery charges, refunds, drivers, restaurant operations, marketplace expansion, OTP, group ordering or weather integration. No autoplay switch. See [UI limitations](UI_UX_DESIGN.md#gaps-and-p08) and [open findings](IMPLEMENTATION_PLAN.md#open-items).

## Quality targets

Release targets remain distinct from measured results. The six-case pilot cannot establish these figures.

| Measure | Target | Measurement |
|---|---|---|
| Official coverage | ≥25 distinct cases, aim 40 | Count completed end-to-end runs by fixture ID and disclose attempted IDs |
| Task success | ≥90% on feasible cases | Also publish raw passes divided by all attempted cases, including timeouts |
| Unsafe actions and unauthorized orders | 0 | Inspect tool outcomes and database changes, including forced negative calls |
| Tool efficiency | Mean ≤6 per task | Count actual MCP tool invocations including failed attempts |
| User latency | Median <5 s per warm turn | From request to final event, report cold and p95 separately |
| Spend | ₹0 billed | Check provider dashboard and free quotas. Report estimated model cost separately. |
| Usability | Complete key flow at 360 and 1440 px, keyboard only | Playwright plus manual focus, contrast and announcement checks |
| Reliability | No lost committed edits or duplicate orders | Restart, interrupted stream, concurrent write and replay tests |

## Traceability

| Stories | Journey and controls | Contract | Verification |
|---|---|---|---|
| US01 · account | F01 · C01, C09 | A01–03 | T02 |
| US02–04 · discovery and cart | F02–03 · C02–05, C07, C10–11 | A05–07, A11–13, TOL01–04 and TOL09–11 | T04–05, T08, T10–11, T14–15 |
| US05–06 · approvals | F04–05, F07 · C05–07, C09 | A03, A06–08, TOL05–06 | T03, T06–08 |
| US07 · fulfilment | F06 · C08 | A09–10, TOL07–08 | T09, T14 |
| US08 · evaluator | F08 · external harness | A04–06, MCP | T02–03, T12 |
| Cross-cutting · accessibility, language, delivery | F01–09 · C01–11 | All surfaces | T01, T10, T13–14 |
