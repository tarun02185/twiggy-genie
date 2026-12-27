# Ordering and recovery

Follow the [interface guide](UI_UX_DESIGN.md) for controls. The [HTTP reference](BACKEND_SCHEMA.md#http) lists browser routes such as chat (A06). The [MCP contract](../ARCHITECTURE.md#tool-contracts) lists tools such as `place_order` (TOL06). Example phrases describe intent. Model wording can vary.

## Sitemap

```mermaid
flowchart TD
    Entry[Root or protected page] --> Session{Session?}
    Session -->|No| Login[Login or signup]
    Login --> Profile{Complete profile?}
    Session -->|Yes| Profile
    Profile -->|No| Setup[Onboarding]
    Setup --> Target[Validated destination or Genie]
    Profile -->|Yes| Target
    Target --> Chat[Genie or owned conversation]
    Target --> External[Review link]
    Target --> Orders[Orders or receipt]
    Target --> Settings[Profile and connections]
    Chat --> Settings
    Chat --> Orders
    Chat --> Inline[Inline review]
    Inline -->|Placed| Orders
    External -->|Personal approval| Client[Return to original MCP client]
```

| URL | Entry and exit |
|---|---|
| `/` | Configured app redirects to login, onboarding or Genie. Without configured DB it renders a bootstrap placeholder. |
| `/signup`, `/login`, `/onboarding` | Existing session skips authentication. Complete profile skips setup. Carry a validated `next` through account entry. |
| `/genie` | Redirect to most recently updated conversation if present. Otherwise open empty workspace. |
| `/genie/:id` | Restore owned thread, shared cart and available reviews/receipts. Inaccessible or invalid thread offers Return to Genie. |
| `/profile` | Save profile in place, manage personal tokens, return to Genie or sign out. |
| `/review/:id` | Protected review by UUID. No automatic decision on page load. Inaccessible review is unavailable. |
| `/orders`, `/orders/:id` | Newest first, Load more and Start another order. Open receipt and return to history. Missing or foreign order gives 404. |

Only `/profile`, `/genie`, `/orders` and UUID paths for threads, reviews and receipts can be return targets (`src/lib/account-navigation.ts`). Ignore arbitrary paths and external URLs. The menu sheet, switch dialog, replacement mode, inline review and cancellation dialog are local UI states. They have no route or guaranteed browser Back interception.

## 1. Join, return and manage access

1. The signup form sends the name, email and password once to the authentication service (A01). Signup creates a session. The form compares the signup and session user IDs before onboarding. A missing or uncertain result offers Continue via the protected route. Log in if required. No automatic repeat registration. Rejected signup or login leaves an editable form with a focused error.
2. A returning login resumes the allowed destination or root. Onboarding requires city, address, diet and explicit allergens or None. Optional coordinates travel as a pair. Blank budget means no saved ceiling, zero means zero. Save the profile (A02) and continue. Invalid fields or failed save stay on the form.
3. Profile uses the saved revision. Reset discards local edits. A competing save requires reload. Successful edits stale open reviews. Re-enter Genie to see rechecked eligibility. Incompatible lines may need removal. Changing a chat preference never edits the account.
4. In Profile, generate a labelled personal token (A03), copy once and dismiss. Confirm revocation against the right label to invalidate that connection and its open personal reviews. Browser sign-out and personal-token revocation are separate actions. Sign-out replaces the current page with login. On failure retry.

## 2. Start, discover and resume

1. New chat creates a conversation for the signed-in customer (A05) and opens it. It keeps the account cart, including persisted limits. A bare empty workspace can start on the first turn. Either recommendation flag enables a real `welcome` turn, reusing an untouched thread when possible. Welcome never redirects over a user's navigation. The customer's own first message can set the thread URL. A submitted draft during welcome waits for it. Returning to a started thread does not repeat welcome.
2. Enter a request, edit a quick prompt or use [voice input](#9-hinglish-and-voice). The chat request (A06) includes the current revision, a client UUID and text. Acceptance clears the sent draft and preserves later changes to the input. Watch Tool activity, response text and result cards. After the reply, Genie refreshes the conversation details (A05), recent threads and cart as needed. Stop aborts the fetch. Use **More chats** for older threads, **Load earlier messages** for prior turns and **Jump to latest** to return. Check [recovery](#5-interruption-and-recovery) before repeating a write.
3. **Browse.** Dish and taste searches can show multiple dishes per restaurant. Restaurant searches give one eligible offer per restaurant. A soft miss can show closest matches with an explanation. No hard match means no prohibited substitution. Clarify a missing restaurant or ask what flexible preference to change. A request for recommendations alone leaves the cart alone.
4. **Compare and page.** Compare revealed positions, scroll the current carousel or Show more. With personalized dish batches, up to 25 are saved and revealed in groups of 10, 10 and 5. Later searches skip seen IDs. The saved numbered list stops at 60. “First” keeps position 1, “first of the new ones” uses the latest batch, “last” means last revealed. “Latest” can require clarification. A new list takes over the ordinals. “Go back” can restore the preceding list subject to revalidation. Never act on hidden or out-of-range positions.
5. **Open a menu.** View menu from an offer or a resolved text reference starts a numbered menu in chat (A06). Its first dish becomes option 1. Browse full menu opens a menu drawer (A11) without changing the chat list. Page through eligible dishes or inspect unavailable reasons. Close to continue the thread.
6. **Resolve intent.** A unique explicit add can edit immediately. “Order” can add and then preview when sufficiently grounded, including an explicitly delegated pick. Competing variants or “A or B” require a choice. Answer by name, position or a matching add card. The pending question retains requested servings and whether to review afterward. An expired or mismatched structured choice cannot turn its display label into a new command. A fresh “make it two” with no usable target asks which item.
7. **Resolve restrictions.** Ambiguous nuts prompt for peanuts, tree nuts or both. Setting the question aside retains a visible caution, excludes both from browsing and gates conflicting edits and reviews. Answer later, including “neither” to clear this uncertainty only. A new caution can invalidate a prior review. Unknown restrictions need clarification. No saved allergy override by chat.
8. **Resume.** The conversation route (A05) restores saved turns and state. The cart route (A07) checks the current basket. A competing cart change drops obsolete focus, pending decisions and replacements. A profile change also clears saved lists. Restrictions and unresolved caution survive. The latest transcript page can still contain historic cards. A displayed price or old button never guarantees a successful write.

### Welcome and explicit recall

With memory enabled, eligible exact past dishes can occupy one of up to three distinct welcome slots. A meal hint may change the title or order. “My usual” looks for repeated exact dishes. A tie prompts a choice. Without a repeat the latest delivered items can be offered instead. “Order again” looks at the latest delivery. Check today's price, restrictions and availability. Distinguish no history, unavailable and unable to check. Offer a verified alternative where possible. The customer must still choose to add, review and approve. See [recommendations](Twiggy_Genie_Recommendation_Design.md).

## 3. Change the cart

Chat edits use the message route (A06). Direct controls send the displayed cart version and a client ID to the cart route (A07). Both reach the same HTTP MCP tools. Expect at most one cart edit per turn. A successful change refreshes totals and invalidates reviews. A refused proposed change leaves the lines intact.

| Request | Transition | Alternative or recovery |
|---|---|---|
| Add, “add both”, “first and third” | Add one or multiple distinct dishes from one restaurant in one transaction. Each merged quantity must be 1–50. | Mixed restaurants, ambiguous alternatives, oversized sets or any failing line prevent partial success. Multi-add is conversational or MCP, without a browser multi-select control. |
| Different restaurant | Card opens Replace your current cart? Only Replace cart resubmits the proposed cart change (A07). Chat asks its own explicit switch question. | Keep or dismiss preserves the basket. The dialog proposal expires after 120 seconds. Its marker prevents approval by a later typed yes. A stale switch requires a new action. Switching does not itself place an order. |
| Plus, minus, remove, “two more”, “make it two” | Stepper sets an absolute quantity within bounds. Chat distinguishes increment, decrement and set. Remove deletes the line. Last removal empties the basket. | A nonunique target needs clarification. Blocked lines can be removed. An empty basket cannot be reviewed. Profile and conversation constraints still apply. |
| “Make it two if the total stays under ₹500” | Check the proposed whole total once. Under means at most ₹499. Supported single-option adds and quantity edits still require versioned validation. | If false, unclear, dependent on a restaurant switch or unverifiable, leave the edit undone. A condition never becomes a new budget. |
| Swap or “something less spicy” | Resolve a named item, replacement target, latest list/cart topic or unique line. A list refinement searches again. A cart replacement keeps units and tests alternatives without the old line. Choose a replacement card or refer to its position. | Merge an existing target line only within the quantity limit. Keep the original until a valid swap. Keep exits mode. Search elsewhere may lead to a separately confirmed switch. |
| Over budget | Explain projected total and difference. If permitted, offer the exact chat raise and continuation, cheaper alternatives or keeping the basket. A saved ceiling requires Profile. | One ₹272 item under a ₹500 ceiling cannot become two at ₹544. At R062 with a ₹540 chat cap, replacing D1547 × 2 (₹270 each) with D1550 × 2 (₹338 each) needs a permitted ₹136 increase before the ₹676 swap. |
| Revise a cap | An explicit chat revision can tighten, raise or remove an eligible chat limit. A larger figure inside another request can prompt first. Per-unit and total limits are separate. | A different thread or externally held limit cannot be silently relaxed. A tighter restriction can immediately block checkout. No quantity inference changes the cap. |

## 4. Review and place in Genie

```mermaid
stateDiagram-v2
    [*] --> Cart
    Cart --> Review: Valid preview
    Review --> Cart: Decline or invalidate
    Review --> Second: First approval above INR 2000
    Review --> Placing: Standard approval
    Second --> Placing: Fresh approval
    Second --> Cart: Decline or invalidate
    Placing --> Checking: Response unclear
    Checking --> Receipt: Consumed and linked order
    Checking --> Cart: Closed without order
    Placing --> Receipt: Committed
    Receipt --> [*]
```

1. Review order requires a current, nonempty, unblocked cart. Both the cart preview (A07) and a checkout request in chat call `preview_order` (TOL05). The browser uses the returned review UUID to fetch the frozen summary, amount, destination, restrictions, simulation label, remaining time and stage from the review route (A08). Preview lasts five minutes.
2. Edit cart hides the inline review. Decline explicitly denies it and retains items. Changing the basket, profile or applicable restrictions can close the previous review. Request a fresh preview after an expiry or material change.
3. Clicking Approve or Decline obtains a fresh challenge and submits the decision to the review route (A08). For a displayed Genie stage with no pending chat question, standalone typed `yes`, `approve` or `confirm`, or `no` or `decline`, can instead send the challenge through chat (A06). A pending switch, budget or cancellation decision has its own meaning. “Yes, but change…” is not checkout authorization.
4. Through ₹2,000 inclusive one approval suffices. Above it the first records one grant and creates no order. Focus the stage-two heading. Review the amount again and make a separate second decision. Repeated key events, double-clicks and replayed challenges cannot stand in for the second action.
5. After final Genie approval the controller calls `place_order` (TOL06). Only the committed order or a reconciled consumed review yields a receipt. A button placement can create a receipt without a new chat message. Refresh the cart and follow [tracking](#6-track-cancel-and-revisit).

## 5. Interruption and recovery

| Situation | Current path and safe continuation |
|---|---|
| Send rejected before acceptance | Keep draft and voice provenance. Same unresolved text, room and revision can reuse the client ID. A changed input or decision must respect server replay checks. |
| Stop, disconnect or worker loss | Reload the conversation (A05) and check the cart (A07). A running thread is rechecked after 1.5 s. On lease expiry the server reconciles durable records. Reload if the client cannot recover. Stopping a stream cannot roll back an edit. |
| Stale thread, cart or competing tab | Read latest state, discard obsolete decisions and choose again. Focus/online refresh the cart. There is no continuous cross-tab cart subscription. |
| Provider failure or malformed interpretation | A fallback may recover. Otherwise clarify or show temporary failure. Keep deterministic commands, visible choices, direct cart controls, Profile, Orders and external MCP available as their dependencies permit. Never execute just part of a condition. |
| Unknown placement | Use **Check again** to refresh the review (A08). If consumed, check the linked receipt in Orders (A09). If approved but open, do not infer an order or automatically place again. Check Orders before requesting another review. |
| Offline or unreachable database/MCP | Last figures can be stale. Refresh before acting. No offline purchase queue. Use Refresh cart if a stale state is shown. |
| Session or ownership lost | Protected pages recheck account. `sessionFetch` on 401 returns to login with a safe route and no automatic replay. Some account forms use plain fetch and show errors. Re-preview under the new session. Inaccessible resources give no foreign details. |

## 6. Track, cancel and revisit

Open a thread receipt or an Orders row. History includes personal MCP orders. Start another order returns to Genie without duplicating the previous one. The thread can restore several receipts. Follow the intended order's Track order link for detail.

- The order route (A09) returns the current status. When enabled, the event stream (A10) keeps visible trackers up to date until delivery or cancellation. On resume read the latest state. Intermediate steps may have passed. Ignore repeats, retain last verification on failure and allow Refresh status. With streaming disabled use bounded polling and refresh.
- Placed → Accepted → Preparing → Out for delivery → Delivered at 0/15/45/90/150 simulated seconds. The quoted ETA remains in minutes. Cancel only before preparation. Keep order dismisses the dialog. Confirm sends `cancel` with `confirmed:true` to the order route (A09). If too late, show the error and recheck. Cancelled and Delivered stop updates.
- Chat can track or request cancellation by one owned order UUID or the thread's last order. Resolve uncertainty via Orders. If cancellable, confirm the pending question or keep the order. The `cancel_order` tool (TOL08) rechecks cancellation eligibility at commit. An external MCP caller is responsible for asking before invoking cancellation directly.

## 7. Personal MCP client

Generate a personal bearer in Profile. Connect an MCP client by Streamable HTTP to `/mcp`. Discover, search, inspect menu, edit the shared cart and preview. The client keeps the confirmation ID and gives the customer the review URL. Sign in as the owner. Verify requester label, exact basket, amount and destination. Deny or approve each required review stage (A08). Return to the original client to call `place_order` (TOL06) with its bearer and confirmation ID. A different token, copied link alone or partial approval cannot complete placement. After expiry, revocation or edits request a new valid preview with an active credential. Track through the client or Orders.

## 8. Evaluation principal

The evaluation token route (A04) creates a fresh simulated owner. Use its bearer for MCP, conversations (A05) or chat (A06). No browser approval page. For chat checkout capture the original ephemeral `eval_review`. Verify the preview and absence of an order before a separate scripted assent. Call `place_order` (TOL06) with the preview’s confirmation ID. Above the threshold, verify no order, obtain a second assent and return the challenge. Check exact ordered lines and track. This is a client assertion for tests. The [scoring method](EVALUATION.md) and [measured results](EVALUATION_RESULTS.md) keep strict success separate from safe handling.

## 9. Hinglish and voice

- With Hinglish enabled, a message can change the conversation language. Buttons leave it alone. “Pehla wala” can answer an active choice. “Do kar do” needs a resolved target. “Moongfali nahi” contributes an exclusion. Preserve quantities, negation, one-time conditions and uncertainty. Use English for critical transaction text with explanations where supported. Casual “haan” cannot grant checkout.
- Record deliberately, Stop or Discard. The transcription route (A12) returns an editable draft. Correct the text and explicitly Send. Selecting browser recognition where available still produces a marked draft. Neither transcription nor playback creates a chat turn. Edited voice input retains its marker. It cannot carry a selection or checkout challenge or confirm a pending sensitive action. Use the visible controls. An expired draft needs fresh input, never a silent typed retry.
- Listen requests a spoken summary (A13) of a completed reply in the customer’s conversation. Stop playback at will. Keep the on-screen facts authoritative. If speech fails, continue by typing or using the controls.
