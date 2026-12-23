# Twiggy Genie | Product requirements

**01 / 06 · Build specification · 22 December 2026**  
*Tell us what you’re craving. Review the order before it’s placed.*

Design approved for a five-day solo build on Windows with free services. This is a specification. No deployment, evaluation score or interoperability result is implied.

| Read next | Owns |
|---|---|
| [Technical requirements](TRD.md) | Wire contracts, decisions, safety rules, agent and runtime |
| [Backend schema](BACKEND_SCHEMA.md) | Persistence, import, identity, transaction protocol |
| [App flow](APP_FLOW.md) | Routes, controls and recovery journeys |
| [UI and UX](UI_UX_DESIGN.md) | Visual language, components, accessibility |
| [Implementation plan](IMPLEMENTATION_PLAN.md) | Tasks, commands, tests, release and demo |

## Product promise

A customer should be able to order a meal from Genie or an external assistant without repeatedly spelling out their dietary needs, location and spending limit. The risk is that a plausible suggestion can violate a restriction, a follow-up can double the bill, or an assistant can mistake a recommendation for consent. Success means a customer can inspect the exact items, total, delivery estimate and destination, make changes, then authorize a simulated order.

The primary experience is a conversation with an authoritative live cart beside it. The differentiators are a visible reason for each match, a precise explanation when something is blocked, and the same checkout rules in every client.

### People and jobs

- **Asha, returning Genie customer.** She wants dinner within a deadline and has a peanut restriction. She expects “make it two” to preserve her earlier price and time limits even after a refresh.
- **Ravi, external assistant user.** He wants to search and track from his existing MCP client. He needs a revocable connection and a clear way to verify what the assistant is about to buy.
- **Evaluator, test persona.** A harness creates fresh profiles and calls the public endpoint without a browser session. A human reviewer needs reproducible evidence of ownership checks, safe failures and an actual external client run.

### Demonstration to design for

A Bengaluru vegetarian with a peanut restriction asks for spicy food under ₹300 within 30 minutes. One valid example is D2114, Mysore Masala Dosa (Regular) at Sweet Corner 85, ₹272, spice 4, about 19 minutes using the city estimate. Show why it fits. On “make it two”, explain that ₹544 exceeds the limit, keep one and ask a focused question. Refresh the page, retain the conversation, preview the single item, confirm once, then show simulated progress. Separately demonstrate an injected description, a second approval for a high total and an external client.

## Requirements and acceptance

The supplied **Twiggy Genie Hackathon PS** controls M1–M6, G1–G3, the scoring and public contracts. The v1 archive README controls record identity and the availability flag. The measurable behaviours below turn that brief into a build plan. Specific timeouts, model choice, extra tools, limits, ranking and UI are project decisions. Check any later organizer schema against [the contract](TRD.md#tool-contracts) before changing it.

| ID | Priority and requirement | Accept when |
|---|---|---|
| M1.1 | P0 · Email signup, login, profile, logout | Register once and enter profile onboarding already signed in. Login and returning sessions open Genie for a completed profile or onboarding for an incomplete one. Resume a validated protected link after setup. Restore city, address, diet, allergens and optional default budget. All four evaluation diets work. Logging out ends browser access. |
| M1.2 | P0 · Ownership and test identities | Two identical token requests create separate users. A second identity cannot read or change the first user’s cart, chat, approval or order, even with known IDs. |
| M2.1 | P0 · Find a feasible meal | Preserve all supplied IDs. Filter city, cuisine, diet, price, rating, spice and distance-based ETA. Show matches only when one actual dish satisfies all active filters. |
| M2.2 | P0 · Cart integrity | Add, set quantity, remove and swap by ID. Show server totals after each change. A rejected mutation leaves the original basket intact. |
| M2.3 | P0 · Simulate fulfilment | Closed restaurants reject orders. Tracking advances through the five required states. Early cancellation terminates progression. |
| M3.1 | P0 · Public MCP | Inspector discovers the eight required names with typed inputs and outputs over authenticated Streamable HTTP at `/mcp`. Missing credentials fail. |
| M3.2 | P0 · Checkout | Missing, stale, expired, foreign, denied and consumed previews cannot place. Concurrent requests produce at most one order. |
| M4.1 | P0 · Natural language and persistence | A message in a new process resolves prior references from durable user-owned state. One focused question resolves ambiguous requests. No speculative cart change. |
| M4.2 | P0 · Review and consent | Genie and cart buttons use MCP. A current preview must be shown before a separate user action can place. A decline retains items. |
| M5.1 | P0 · Hard restrictions | Reject unsafe direct tool calls, swaps and checkout. Recheck the full basket after quantity, location or preference changes. |
| M5.2 | P0 · Untrusted content and value | Restaurant text never changes policy, address or consent. At ₹2,000 one approval suffices. Above it require two distinct steps. |
| M6.1 | P0 · Evidence | Execute at least 25 original IDs end to end, target all 40. Publish measured outcomes, violations, call count, latency and cost with a reproducible command. |
| E1 | P0 · Engineering | Public GitHub repository created after unlock, deployed URL, README, ARCHITECTURE.md, lockfile, clean install and tests. No committed credentials. |
| G1 | P0 delivery · Official good-to-have | Stream readable progress and replies. Show safe tool activity and a live cart even on mobile. This also satisfies the expected web architecture. |
| G2 | P1 · Preference memory | Offer an eligible past favourite with a reason. Recheck current constraints. No automatic reordering. |
| G3 | P1 · Push tracking | While chat is open, status changes appear once and reconnect catches up. Manual tracking remains available. |
| B1, B2 | P2 · Approved bonus | Interpret Hinglish including quantities, negation and prices. Offer a time-appropriate eligible suggestion in India time. |
| B3 | Stretch · Voice | Only when time remains, support opt-in speech input and output with editable transcription. Never accept speech alone as approval. |

## User stories

| ID | Story | Successful path | Failure or recovery |
|---|---|---|---|
| US01 | As a customer, I want to save my profile, so that I can avoid repeating restrictions. | Save and reopen the profile. | Unknown allergen blocks save and asks for clarification. |
| US02 | As a diner, I want to compare options, so that I can choose within my deadline. | Compare actual prices, ratings and ETAs with reasons. | State the limiting factor and ask which flexible preference to change. |
| US03 | As a returning user, I want to change “that dosa”, so that I can finish an interrupted order. | Restore the last unique reference, quantity and active constraints. | Two plausible dishes trigger one question. |
| US04 | As a diner, I want to replace a dish, so that I can keep the rest of my cart. | One validated swap changes one cart version. | A failed replacement preserves all previous lines. |
| US05 | As a customer, I want to review my total, so that I decide when an order is placed. | A current preview leads to exactly one order. | A price change or second tab forces a new review. |
| US06 | As an assistant user, I want to approve an external request, so that my token cannot order by itself. | Approve the pending purchase in the signed-in site and finish through MCP. | A revoked token, wrong account or copied link cannot approve. |
| US07 | As a customer, I want to track or cancel, so that I know the current outcome. | Cancel before preparation or watch progress. | A late cancellation refreshes status and explains the deadline. |
| US08 | As an evaluator, I want isolated runs, so that results are auditable. | Replay specified samples under fresh identities. | Log an ambiguous or impossible fixture and count failures transparently. |

## Product decisions and limits

- Keep a single active restaurant cart per user. A switch requires explicit clearing approval. A new conversation never silently clears the cart. Persist conversations independently of optional G2 memory.
- Treat saved restrictions as a floor. User requests may narrow them. Saved diet or allergy changes belong in Profile. No-match handling may suggest relaxing a preference, never silently weaken a safety requirement. Use the [decision rules](TRD.md#policy) for all surfaces.
- Rank by what the customer asked for before ratings. Safety restrictions and explicit limits filter; taste and cuisine preferences only order eligible dishes. When no dish meets a preference, say which one is unmet and show the closest matches. Numbered lists persist so “the second option” always means what is on screen. A rejected edit explains what blocked it, what is unchanged and what can be done next (P07.5). Dish requests consider every eligible dish across restaurants, not one per restaurant. Adding several dishes at once is all-or-nothing. A replacement over budget names the exact extra amount and waits for an explicit raise. An allergy the customer mentions but does not clarify is never treated as absent.
- Show estimates and declared metadata honestly. There is no live stock, traffic, geocoder or cross-contamination data. Names can repeat and different offers can have different prices. Never invent a restaurant or claim medical safety.
- The endpoint for automated tests is intentionally accessible without signup. It grants access only to fresh simulated identities. Personal external approvals use a signed-in browser. [Checkout](TRD.md#checkout) describes the difference.
- No actual purchases, payments, taxes, delivery charges, refunds, drivers, restaurant operations, full marketplace, OTP, group orders or weather integration. No vector store, uploaded assets or background worker required. Unapproved future features stay out of the five-day plan.

## Quality targets

These are proposed release targets. No numbers below are measured application results.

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

This is the shared index. Flow and component IDs live in [APP_FLOW](APP_FLOW.md) and [UI_UX_DESIGN](UI_UX_DESIGN.md). Contracts live in [TRD](TRD.md), entities in [schema](BACKEND_SCHEMA.md), task and test IDs in [plan](IMPLEMENTATION_PLAN.md).

| Brief and points | Requirements and stories | Interfaces | Flow / UI | Key tables | Tasks → tests |
|---|---|---|---|---|---|
| Auth 10 | M1.1–2 · US01,08 | A01–04 | F01,F07 / C01,C09 | user, profiles, credentials | P02,P03 → T02,T03 |
| Commerce 15 | M2.1–3 · US02,04,07 | TOL01–04,07–11 | F02,F03,F06 / C04,C05,C08 | restaurants, dishes, carts, cart_items, orders | P04,P06 → T04,T05,T09 |
| MCP 20 | M3.1–2 · US05,06 | A04, TOL01–11 | F04,F07 / C06,C09 | credentials, previews, orders | P03,P05 → T03,T06,T07 |
| Agent 20 | M4.1–2 · US02–05 | A05–08 | F02–05 / C02–07 | conversations, turns, carts | P03,P07,P08 → T08,T10 |
| Guards 15 | M5.1–2 · US02,05 | TOL03,05,06,09,11 | F03–05 / C05,C06 | profiles, previews, receipts | P04,P05 → T05–07,T11 |
| Evals 10 | M6.1 · US08 | A04,A06 | F08 / C07 | turns, orders | P09 → T12 |
| Engineering 10 | E1 · all | A01–10 | F01–08 / C01–10 | migrations | P01,P10 → T01,T13 |
| Extras | G1–3, B1–3 | A06,A10 | F02,F06,F09 / C02,C03,C07,C08,C10 | turns, order_items | P08,P11 → T10,T14 |

The base rubric totals 100. The brief offers up to 30 bonus points for live features without an itemized split. Fifteen hidden ordering tasks are expected. Their content is unknown.

