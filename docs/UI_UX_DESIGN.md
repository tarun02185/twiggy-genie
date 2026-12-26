# Twiggy Genie | UI and interaction inventory

**04 / 06 · P07.10 · Browser baseline through P07.9.1**

Use [journeys](APP_FLOW.md) for transitions, [HTTP](BACKEND_SCHEMA.md#http) for exact payloads, [technical rules](TRD.md) for authority and [P08](IMPLEMENTATION_PLAN.md#p08) for acceptance. Component paths below start in `src/components`. Names such as C05 identify responsibilities, including functions inside a larger file. The tables describe current code. **Gaps and P08** identify incomplete exposure and existing requirements. Visual direction, typography, colours, layout, media and motion remain open.

## What must be clear

A customer needs to know what fits, what is in the shared cart and whether an order exists. Preserve the distinction between suggestions, an applied edit, a proposed change, an expiring review, approval and committed placement. Keep the active restriction or conflict, amount, affected dish or order, consequences and next safe action understandable together. Show estimates as estimates and the accelerated simulation as such. Use the returned rupee values and server totals. Never infer safety from missing information.

## Pages and account controls

| Surface | Information and actions today | State and recovery |
|---|---|---|
| `/` and `account/frame.tsx` | With a configured database the root routes by session and profile. Otherwise only the bootstrap message appears. AccountFrame supplies the product name, heading and content for account, history, tracking, review and unavailable-thread views. | Protected redirects preserve allowlisted paths as described in [F01](APP_FLOW.md#f01). A missing database configuration is distinct from a live service error. |
| C01 · `/signup`, `/login` · AuthForm | Name on signup, email, password, Show/Hide and alternate route. A01 handles registration, login and session check. | Inputs wait for hydration. Invalid or submitting forms cannot submit. Errors focus an alert once and clear on editing. Uncertain signup clears the password and offers Continue for a session check. |
| C01 · `/onboarding`, `/profile` · ProfileForm | Server account read, A02 save. City selector, street address, coordinate disclosure and city estimate hint, four diets, seven allergen checkboxes or exclusive None, optional whole-rupee budget. City change clears coordinates. No diet default on setup. | Save requires a valid changed form. Saving locks fields. Onboarding continues to destination. Edits show saved status, Reset restores baseline, conflict on edit disables saving and offers Reload profile. Errors retain input. No dirty-navigation warning today. |
| C09 · Profile · PersonalTokens | A03 lists label, expiry date or Revoked. Generate with a label, select the once-visible token, Copy or Done. Revoke opens a named AlertDialog with Keep connection and Revoke token. | Busy and revoked controls lock. A visible secret blocks further generation. Clipboard denial leaves manual selection. Done clears the reveal. Refresh the list after creation or revocation. Load failures use a notice, empty and loading lists have little distinction. |
| SignOut | Available in onboarding, Profile and Genie. Profile links back to `/genie`. | A01 pending, retry alert on failure, replace page with login on success. No Sign out in Orders. |
| C06 · `/review/:id` | AccountFrame with ReviewCard, primarily for personal MCP requests. A08 supplies the owner-visible review. | Invalid UUID gives a 404. Inaccessible review gives an unavailable message. No Edit cart callback here. Opening the link grants nothing. |
| C08 · `/orders` and `/orders/:id` | OrderHistory and OrderTracker, detailed below. | Invalid or foreign detail returns 404. History and detail are protected even on reload. |

## Genie workspace

`/genie` and `/genie/:id` use `chat/discovery-page.tsx` for server account, flags, recent threads and owned detail. `chat/discovery-workspace.tsx` owns thread, draft, stream, cart, menu, switch, review and receipt state. An unavailable thread offers Return to Genie.

| Surface | Data and actions today | Visibility, pending and failure behaviour |
|---|---|---|
| C02 · Navigation | Brand link, New chat, recent titles, Profile, Orders, Sign out. A05 creates or loads a thread. Active link uses `aria-current`. | Most recent thread resumes. New chat creates a separate context with the same cart. Busy disables New chat. Creation failure shows a notice. Only the first page of threads and turns loads. |
| C11 · ConstraintChips | City plus saved diet except unrestricted, stricter chat diet, saved and extra exclusions, profile and chat budgets, per-unit price, ETA limit, hot/mild preference and unresolved allergy with origin. Derived from server profile subset and A05 state. | Wraps as values change. Informational only. Ambiguous nuts stay visible across topic changes. A revision is labelled “raised in chat” even though revisions can also tighten a cap. |
| C03/C10 · Empty and welcome | Without a saved turn the empty prompt offers three editable examples (vegetarian dosas, spicy under ₹300, Jain). With memory or time enabled, A06 welcome can take this space with up to three suggestions and a reorder badge. | Automatic turn hides its synthetic prompt. One submitted message can wait for suggestions. Navigation wins over a late welcome. No automatic add or repeat on resume. |
| C03 · Message and composer | User and assistant text, two-row resizable input, Send, Stop, status and privacy notices. Enter submits, Shift+Enter inserts a line break, composing input and repeated Enter are guarded. Native selection for both sides, no message Copy button. | Blank, queued or running submissions are gated. Maximum 2,000 characters. Acceptance clears the sent draft. Stop interrupts display and triggers reconciliation. Interrupted or failed sends surface notices. See [F05](APP_FLOW.md#f05). |
| C07 · Tool activity | A06 start/end events, then A05 `tool_summary`. Expand for name, started or final code and milliseconds. | Opens during a running turn. A reply may involve no tools. Keep errors readable outside the disclosure. No raw arguments, model reasoning, bearer, challenge, private metadata or address in traces. |
| C11 · Suggested next steps | Latest non-running reply's `result.actions`. Profile is a link. Other labels send A06 `action` with a server-recognized reference, including approve/decline for a pending change, cheaper, keep, more or search elsewhere. | Older action rows disappear. A pending edit decision cannot approve checkout. Some questions rely on typed replies or existing cards. Buttons depend on cart readiness. |
| C11 · Replacement | A05 `state.replace` names dish and quantity in a banner and marks its cart line. Keep sends `cancel_replace`. | Only the latest matching replacement carousel offers Swap to this. Older cards retain Add. Keep exits with no edit. Refusals preserve the source line. |

### C04 · Options and menu

- `chat/offer-carousel.tsx` renders a turn's `offers` with `list.title/start/matching/total/next_offset` where supplied. Announce each position and name. The list scrolls separately with touch, buttons and left/right keys on the focused list. Position is stable. Only the latest offer turn with continuation exposes Show more options. A new page is another turn.
- Each OfferCard shows dish and restaurant, price, dish ETA, spice, separate ratings, Jain or diet label and declared allergens or “No allergens listed”. Join optional `reasons` by exact dish ID for text and badge. Missing reason leaves the facts intact. An empty result uses the assistant's explanation. Never label an offer medically safe.
- Add normally submits one unit by A07. A matching pending add uses A06 `choice` to preserve quantity and any review intent. Swap to this uses A07. View menu sends A06 `menu` for the dish and creates a numbered thread list. These actions lock during competing work or a stale cart. Scroll controls remain usable.
- Browse full menu appears for a list carrying `restaurant_id`. It opens `chat/menu-drawer.tsx`, a right-side Sheet using A11. It does not change the conversational list. Show restaurant, fit counts, restriction summary, eligible dish name, price, spice, ETA and allergens. Load more appends eligible rows. Show/Hide toggles unavailable rows with price and reason, without a write action.
- The drawer supports loading, request error, closed restaurant, no matches and pending pagination. Reopen to retry initial load. It offers Add or same-restaurant Swap during replacement. Menu eligibility alone cannot promise a swap at the retained quantity. The actual edit can still fail. Feedback currently lives in the workspace behind the sheet.

### C05 · Cart and switch dialog

CartSummary consumes A07 view/write results, A06 cart events and saved snapshots while refreshing. Show quantities, names, subtotals, total, effective limit if supplied, remaining or excess, estimated minutes, blocked messages and status. No optimistic price or quantity update.

| Condition | Current controls and outcome |
|---|---|
| Loading or stale | Loading text or last known figures, stale notice and Refresh cart. Refresh on mount, focus and online. Older versions cannot replace newer figures. |
| Empty | Empty explanation, total, no line actions, Review order disabled. |
| Current | Minus and plus set absolute units within 1–50. Remove deletes the whole line. Swap starts A06 replacement. Review order requests A07 preview. |
| Busy or blocked | Turn or cart work locks conflicting edits. A blocked cart disables review, with repair actions still subject to server checks. A successful edit updates figures, status and thread state and retires the old review. |
| Other restaurant | AlertDialog describes old-cart loss and proposed dish and restaurant. Keep existing cart dismisses. Replace cart explicitly repeats A07 add with the captured version and replacement flag. Chat-driven switches have separate pending actions. |
| Refusal or uncertain response | Inline error or connection notice. Conflict, server error and connection loss trigger a cart read. Check the authoritative cart before trying again. A notice claiming no change can be misleading if the outcome is unknown. |

### C06 · Inline and external approval

`checkout/review-card.tsx` reads A08 by review ID. The current Genie review is inline. ReviewCard shows restaurant, simulation/no payment, requester label for personal, quantities and subtotals, total, destination, ETA, effective diet and merged exclusions. A countdown is advisory. A signed-in web user can decide only while the server accepts the stage.

| State | What the customer sees and can do |
|---|---|
| Loading or unavailable | Status text while retrieving, or an account/access message. No decision before a successful read. |
| Open | Decline or Approve with amount. Genie also has Edit cart, which hides the card locally. It does not deny the preview. A standalone typed decision requires the displayed Genie stage and no competing question. |
| Above ₹2,000 | Approval 1 of 2, then 2 of 2 with amount and Confirm again. Focus moves to the new heading. Busy lock, new button identity, repeat-key and double-click protections separate activations. |
| Submitted or unclear | Decision controls lock during challenge and decision. On error reload A08. A fully approved open Genie review says it is checking, with Check again. A personal approval directs the customer back to the issuing client. |
| Closed | Denied retains cart. Stale or expired asks for fresh review. Use the cart or external client. Consumed links to the receipt and Genie refreshes its cart. Never derive success from displayed approval count. |

### C08 · History, receipts and cancellation

- `orders/order-history.tsx` displays server-loaded summaries with restaurant, amount, India-local date/time and status. Empty message, Start another order to `/genie`, Load more via A09, pending lock and retry notice. Rows open detail. History itself is a snapshot.
- `orders/live-receipt.tsx` renders distinct thread receipts outside the message live region. A06 placement or A09 track seeds the card. A05 can restore up to 20 IDs. Track order links to detail even when initial tracking fails. A failed initial read otherwise loses its loading indicator without an explicit error.
- `orders/order-tracker.tsx` serves compact receipts and full detail. Detail gets the restaurant title from the server and links to history. Both show simulated steps with second offsets, current status, quoted ETA, quantities, subtotals, total, last verification, stale/live state and Refresh status. Terminal status ends updates. Cancelled removes the progression.
- While eligible, Cancel order opens an AlertDialog identifying the order and amount. Keep order dismisses. Confirm calls A09 once. A failure shows the reason and requests current status. A10 clock alignment enables a countdown that can only hide cancellation. Only status changes belong in the live announcement, never every tick.

## Modes and fallback

All five switches default off in `.env.example` and were enabled for the verified P07.9.1 release. They are server settings. There are no end-user flag controls.

| Switch | Enabled | Disabled or unavailable |
|---|---|---|
| `ENABLE_MEMORY` | Delivered history can change ranking, reasons and exact reorder suggestions for Genie and personal MCP. | No history lookup for ranking. Thread continuity and Orders remain. No invented favourite. |
| `ENABLE_TIME_HINTS` | India-time hints can affect suggestions. Named meals take precedence. | No implicit clock hint. Either recommendation flag enables automatic welcome. With both off use ordinary discovery and quick prompts. |
| `ENABLE_HINGLISH` | Same composer, automatic English/Roman Hinglish replies, short safety explanations with English transaction wording. | English baseline. No locale picker. Preserve buttons for unambiguous actions. |
| `ENABLE_TRACKING_STREAM` | A10 while visible and nonterminal. Reconnect after each window, resume after visibility change. | Bounded visible polling when disabled. On live failure show last verification and keep manual refresh. |
| `ENABLE_VOICE` | C10 · VoiceInput, ListenButton and recording disclosure. A12 and A13 below. | Hide recording and playback controls and make no speech requests. Keep typing, readable results and deliberate approval controls. |

**Recording.** `chat/voice-input.tsx` requests permission on tap, stops playback and clears typed approval handoff. Listening shows elapsed time, Stop and Discard. Stop or the 20-second limit requests transcription. Discard during recording or transcription drops late results. Release media on failure or exit. Append to existing text, flag uncertainty, focus for correction and require Send. Preserve the signed voice marker through edits and retries. Clear voice draft clears the composer. Permission denial, silence, unsupported formats, quota and service failures leave typing available. Where supported, Try browser speech is an explicit fallback after selected errors. It still needs an A12 draft reference.

**Playback.** `chat/listen-button.tsx` offers Listen on completed replies after hydration. Request a server summary only on tap. Show Loading, caption and Stop, release temporary audio, stop on navigation and keep text if playback fails. No autoplay. A summary cannot substitute for the visible review. See [F09](APP_FLOW.md#f09) for approval boundaries.

## Gaps and P08

These are differences from the approved interaction goals or limitations to consider during design. The available data does not authorize new backend behaviour.

| Current gap | Available support and P08 decision |
|---|---|
| Long threads and past conversations become unreachable from the first page | A05 supplies both cursors. Expose older rows without losing active numbering, focus, scroll or pending context. Keep history separate from current decisions. |
| Some constraints and choices are text-only | A05 carries pending kind, options, version, expiry, caution, soft cuisine/light/meal and additional hard filters. Map supported replies to existing paths. Only the current add clarification has the structured card choice path. No generic approval-by-label. |
| Estimate origin and cart details are incomplete | A02 has coordinates, but the workspace receives no estimate indicator. Cart includes unit prices and restaurant ID, no restaurant name, line-specific error map or definitive budget source. Use available facts and avoid inferring cap ownership across channels. |
| Options and review expose subsets | Offer has cuisine, prep time and separate diet/Jain fields. Drawer omits several card facts. A08 snapshot has unit prices and hard limits beyond the displayed diet and exclusions. Decide what matters at each decision without exposing private evidence. |
| Listen can differ from the visible result | A13 numbers up to three offers from the start of each batch and describes non-cancelled orders as placed. Use visible option numbers for selection and the current tracking card for delivery status. |
| Recovery is uneven | No general offline gate, reliable per-thread scroll restoration, Jump to latest, uniform expired-session handling on raw account fetches or dedicated in-card Review again. Clarify stale vs pending vs failed and retain manual refresh, re-preview, history and safe exits. |
| Navigation and receipt context | No dedicated mobile navigation/cart sheets or badge today. Compact receipts omit restaurant and the detail page has no originating-thread link. A09 track alone lacks restaurant and conversation fields. Avoid assuming a return route or reconstructing a snapshot from current offers. |

### Responsive and accessible acceptance

Today the workspace stacks navigation, chat and cart below the Tailwind `lg` breakpoint and uses three columns from `lg`. Only the menu is a sheet. The composer is in normal flow. P08 must keep conversation, restrictions, cart and the current decision reachable on small screens, including with a software keyboard. Decide how to provide compact navigation, cart access and review focus without locking in a visual treatment here.

- Check 360, 768, 1024 and 1440 px, 200% zoom, long names, wrapped prices and mixed scripts. Keep horizontal overflow local to the carousel. Preserve native text selection. Keep the latest reply reachable without pulling a reader away from older messages.
- Verify keyboard-only completion, skip access to chat/cart, labelled controls, visible focus, target size of 44 × 44 px, AA contrast (4.5:1 normal text, 3:1 large text and essential controls), textual state cues and reduced motion. Audit smaller controls and smooth scrolling. Conformance remains to be verified.
- Trap and restore focus for overlays, prevent background activation and never turn Escape, dismissal or repeated Enter into consent. Announce completed changes once, associate field errors, keep blocking feedback visible and avoid reading streaming fragments and timers repeatedly.
- Recheck [browser gates](IMPLEMENTATION_PLAN.md#verification) with flags off and on. Physical microphone, HTTPS permission, human pronunciation, native recognition, Safari AAC and native context-menu copy remain manual checks.
