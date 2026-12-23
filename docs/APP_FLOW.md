# Twiggy Genie | Navigation and journeys

**03 / 06 · Interaction contract**  
[Requirements](PRD.md) · [Tools and rules](TRD.md) · [HTTP inventory](BACKEND_SCHEMA.md#http) · [Visual states](UI_UX_DESIGN.md) · [Tests](IMPLEMENTATION_PLAN.md#verification)

A route identifies a resource. A temporary drawer, cart, clarification or checkout dialog is a state of the current screen. Keep a stable URL for every conversation, order and pending external review so reload can recover safely.

## Sitemap

| Route | Audience and purpose | Entry, next destination and back behaviour |
|---|---|---|
| `/` | All, redirect only | No session → /login. Incomplete → /onboarding. Complete → /genie. |
| `/signup`, `/login` | Guests, email and password | Signup creates a session and opens onboarding. Login or an existing session opens onboarding for an incomplete profile, otherwise the validated destination or /genie. |
| `/onboarding` | Signed in, incomplete profile | Saving the profile resumes the validated destination or opens /genie. A completed profile goes there immediately. Edit preferences at /profile. |
| `/genie` | Signed in, complete | Open most recently updated owned thread, or show empty welcome. Create on first message or New chat then replace URL with /genie/:id. |
| `/genie/:id` | Owner, live chat and cart | Reload A05 and A07. Back closes overlay first, then returns to previous app route. |
| `/orders` | Signed in, history | Open owned receipt. Empty action returns to /genie. |
| `/orders/:id` | Owner, receipt and timeline | From chat, confirmation success or history. Back to originating thread or /orders. |
| `/profile` | Signed in, preferences and personal tokens | Save in place. Return to last valid Genie route. Alert before discarding edits. |
| `/review/:id` | Owner, personal MCP approval | External link opens this protected view. After approval show “Return to your assistant”. Never auto-place on page load. |

Protect routes on the server as well as in navigation. For protected deep links, preserve only a validated local path in the login return state. Reject absolute or protocol-relative redirects. Never place a token or confirmation ID in navigation. A missing or foreign resource shows the same unavailable message and safe link. No automatic fallback to another user’s most recent data.

```mermaid
flowchart TD
    Entry[Open site or protected link] --> Auth{Signed in?}
    Auth -->|New guest| Signup[Sign up]
    Signup --> Session[Automatic sign-in]
    Session --> Setup[Onboarding]
    Auth -->|Returning guest| Login[Log in]
    Login --> Profile{Profile complete?}
    Auth -->|Yes| Profile
    Profile -->|No| Setup
    Setup --> Dest{Pending review link?}
    Profile -->|Yes| Dest
    Dest -->|Yes| Review[External approval]
    Dest -->|No| App[Requested page or Genie]
    App --> History[Orders and tracking]
    App --> Settings[Profile and tokens]
```

Desktop rail offers New chat, recent threads, Orders, Profile and Sign out. Mobile header opens a navigation drawer and a separate cart sheet with quantity badge. Only one overlay at a time. Escape, backdrop or Back closes a non-destructive overlay and restores focus to its opener. Closing a review has no approval effect. A deliberate decline is a separate action.

## F01 · Join, return and revoke

**US01 · C01, C09 · A01–03**

1. Signup collects name, email and password. Trim name and email, validate email and an 8–128 character password, never trim the password. Show/hide toggles visibility only. Disable submit while invalid or pending. On failure keep nonsensitive input and place focus on the first error. On success clear the password, verify the session belongs to the registered user, then open onboarding with the validated return path. If the response or session is unavailable, offer a session recheck through the protected onboarding route and login recovery. Never repeat registration or resend the password automatically.
2. Login validates email/password via A01. Use a generic credential failure. A successful authenticated session routes through the profile check. Logout clears session, active streams, client caches and local private state, then replaces history with login. Server routes still recheck identity on browser Back.
3. Onboarding selects one of six cities, street address, one diet, declared allergens or explicit none, optional budget and optional coordinate pair. Show estimate disclosure if blank. Use the [storage validation](BACKEND_SCHEMA.md#identity). Save A02 only when complete. Do not request mobile OTP. Failed save stays on the form.
4. On Profile, dirty fields enable Save changes. Reset restores the last saved copy. A stale revision offers Reload. A successful edit invalidates pending reviews and refetches cart before further action. Explain blocked lines. A chat message alone cannot remove a saved allergy.
5. Personal token actions use A03. Create requires a valid label. Reveal once and support Copy, then Done removes the secret from view. A clipboard failure permits selecting the visible value. Revoke opens a specific confirmation. Disable a revoked row and invalidate its pending reviews. Never offer a “show again” control.

## F02 · Discover, clarify and resume

**US02, US03 · C02–05, C07 · A05–07**

1. New chat creates an owned thread, leaving the shared cart visible. A quick prompt fills an editable composer. Enter sends, Shift+Enter inserts a newline. Ignore composition events while a keyboard IME is active. Disable send for empty, offline, busy or >2,000 characters. Persist a client request ID through a retry.
2. A06 returns an accepted event and activity. Stop stops display and aborts the fetch. Reconcile the server outcome on reconnect. Never imply that aborting a stream reversed an edit.
3. **Browse** runs TOL01, optionally TOL02. Results appear as a horizontally scrolling carousel of up to ten numbered cards with a specific DID, restaurant and reasons. Numbers come from the persisted list, so scrolling never renumbers and “add the fifth one” means card 5. Dish, cuisine and taste requests search dishes across every eligible restaurant (TOL01 `group:"dish"`), with restaurant variety among equal matches; asking for “restaurants serving dosa” returns one offer per restaurant. If a soft preference such as spicy has no exact match, the reply says so and shows the closest eligible dishes first. “View menu” adds a numbered menu list to the thread through A06 with total and matching counts; “Browse full menu” opens a drawer listing every dish, loading more as needed, with the reason each unavailable dish can't be ordered. “Show more” continues the same numbering; “go back to the previous options” restores the earlier list; “compare the second and fourth” answers without a tool call. No free-form tool argument from the browser. A named restaurant that cannot be found remains unresolved. Offer choices, never invent a match.
4. **Order something** with enough information chooses a feasible offer, runs TOL03 then TOL05 and enters F04. A recommendation request alone never changes the cart. “Order this” resolves the visible choice by stable ID. On a fresh thread “make it two” without a unique reference asks “Which item should I make two?” Show up to three safe choices, otherwise ask for a dish.
5. An ambiguous allergy (“I'm allergic to nuts”) asks “peanuts, tree nuts, or both?”. Cancel or a new topic sets the question aside but keeps a visible caution chip: lists leave both out and say so, and adding or reviewing a dish that declares either asks the question again before anything changes. “Both”, “peanuts”, “tree nuts” or “neither” resolves it for this conversation only. Clarification chips submit only the selected pending option. Refresh invalidates a pending choice if its version changed. For “something nice” ask one preference question. If no feasible option exists, explain the constraint and ask one targeted question about flexible criteria. No allergy override chip.
6. Reload reads A05, replays completed messages and retrieves A07 view. A running operation shows pending and refreshes its status. Reuse the stored focus only when valid. In a second tab an external change triggers version reconciliation, never a silent overwrite. Switching threads cancels subscriptions and removes old suggestion highlights.

## F03 · Change the cart

**US03, US04 · C04, C05 · A06, A07**

| Action | Validation and actual call | After success | If blocked |
|---|---|---|---|
| Add | Eligible offer, current version, TOL03 | Update badge, total and focus from Cart | Keep prior cart and explain |
| Add from another restaurant | Store proposed offer and old version. Ask “Replace your current cart?” | Explicit Replace invokes one versioned TOL03 with replace_cart. Keep existing cart dismisses. | Missing assent or stale cart prevents replacement |
| Plus, minus, “make it two”, “two more”, “remove one” | TOL09 with absolute quantity. Minus disabled at 1, plus disabled at 50 | Render returned lines only | At ₹544 against ₹500, leave one ₹272 item and say “Two would cost ₹544, ₹44 over the ₹500 limit you set in this chat. Nothing changed.” Offer Raise budget to ₹544 and continue, Find cheaper options and Keep current cart. If the limit is the saved profile budget, offer Edit profile budget instead of a chat raise |
| Add several, “add both”, “add the first and third” | All picks from one restaurant go in one TOL03 call with `additional_items`, validated together | One version change; reply names every dish | Nothing changes if any line fails; a budget refusal offers one raise that completes the whole add. Picks from different restaurants ask which one |
| Swap, “replace this” or “less spicy” | Cart Swap sends a replace selection. Genie enters replacement mode for that line and lists same-restaurant feasible options checked against the projected cart without the original line. Candidates that fit everything except the order budget are priced at the retained quantity: the reply names each one's cart total and how much it is over, and offers “Raise to ₹N and swap” (chat limit within the profile budget), Edit profile budget (profile limit), Search other restaurants or Keep. A banner names the item; only that turn's cards offer Swap to this. “Replace it with the second option” uses the active numbered list. TOL11 replaces | Preserve original units, reprice once, leave replacement mode | Keep original if no replacement or validation fails. With no replacement at that restaurant, say so, keep the cart and offer Search other restaurants or Keep. Cancel or Keep ends the mode without a write |
| Remove | TOL10 for selected ID, including blocked lines | Last removal empties cart and disables review | Missing line prompts refresh |
| Change chat budget | “Increase my budget to 600”, “I can spend 500 instead”, “remove the budget for this order”, “forget the earlier price limit” are explicit assent. A larger cap mentioned inside a new search asks first. “Keep it below 250 per item” tightens immediately | A recorded plan revision re-validates the existing cart through one versioned write (or completes the refused edit), then refresh. For an empty cart update only the conversation. Saved profile values never change | Above saved default, offer Profile or a cheaper option. Diet and allergens are never touched |
| View cart | A07 view → TOL04 on mount, focus and reconnect | Ignore older versions | Mark last known figures stale and disable checkout |

Disable conflicting edits throughout a pending write. A successful edit invalidates any existing review. For a stale write show “Your cart changed in another window”, fetch fresh state and require a new action. Navigation never applies a proposed switch.

## F04 · Review and place in Genie

**US05 · C06 · A07, A08**

```mermaid
stateDiagram-v2
    [*] --> Editing
    Editing --> Review: Valid preview
    Review --> Editing: Deny or edit
    Review --> Stale: Expired or changed
    Review --> Second: Approve above threshold
    Review --> Placing: Approve standard total
    Second --> Editing: Deny
    Second --> Stale: Expired or changed
    Second --> Placing: New approval
    Stale --> Review: Refresh and preview again
    Placing --> Reconcile: Ambiguous response
    Reconcile --> Receipt: Order found
    Reconcile --> Editing: No order and review closed
    Placing --> Receipt: Committed
    Receipt --> [*]
```

1. Enable Review order only for a fresh, nonempty, unblocked cart. Use TOL05 via A07 or the agent. A08 retrieves the frozen summary, source, expiry, restrictions, quantities, destination, total and ETA. Show “Simulated order • no payment”. Request the current one-time stage challenge separately. No consent on GET.
2. Show the current review inline and in a focused dialog on request. Keep “Edit cart”, “Decline” and the amount-labelled action visible. Closing the dialog retains the inline pending card until expiry. Editing changes nothing until the mutation succeeds. Decline sends a denial via A08 and retains the basket. 
3. An explicit click or new typed “yes” with the active stage nonce reaches the same controller. If a dialog is open, users can close to the inline card to type. Clear the nonce on unrelated input, thread change or expiry. “Yes, but swap…” is an edit. A generic “yes” with no active review cannot place.
4. At exactly ₹2,000 the standard path requires one decision. Above ₹2,000 show a separate second screen, amount, stage 2 of 2 and a fresh deliberate action. Never carry an Enter key repeat into the next stage. The first action alone creates no order.
5. Lock controls during submission. Only committed TOL06 results produce a receipt and a link to /orders/:id. Append a safe receipt summary to chat. Keep the cart empty only when the response or refetch confirms it. If the network drops, enter F05.

## F05 · Failed and interrupted operations

| Situation | User feedback and safe destination |
|---|---|
| Network offline | Keep a local unsent draft in memory. Freeze mutations. On reconnect refresh identity, conversation and cart. Never queue an approval. |
| Expired or rejected preview | Disable old controls, show changed fields and “Review again”. Re-fetch TOL04 then TOL05. Never reuse a stage nonce. |
| Unknown placement outcome | Show “Checking your order”. Re-read A08 review status, obtain the linked order_id if consumed and verify it through A09. Open the receipt if found. If still unknown, keep ordering disabled and offer Check again. If an approved but unconsumed review expires, reconcile one last time, then offer a fresh review. |
| Simultaneous turn | Wait for active turn, reload A05, offer to resubmit the draft as a new turn only after reconciliation. |
| Provider busy or malformed result | Explain a temporary failure. Preserve cart. Retry read-only work or allow manual cart controls. Never claim a successful order from model text. |
| Rejected restriction | Explain the item and conflicting rule without exposing another customer. Offer verified alternatives or removal. |
| Expired session | Stop streams, clear private state, route to login with safe return path. Old Genie approvals require another preview. |
| Inaccessible order or token | Generic unavailable page with Orders or Profile link. No distinction between missing and foreign IDs. |

## F06 · Track, cancel and revisit

**US07 · C08 · A09–10**

Open an order from its chat receipt or history. Show restaurant, item snapshots, total, quoted ETA and accelerated timeline. Refresh uses TOL07. While visible use [status updates](TRD.md#streams-and-simulation). On a status change update chat and order views without adding duplicate announcements. On disconnect show the last update and Refresh.

Only show enabled Cancel order when cancellable. A confirmation dialog names the order and total. “Keep order” dismisses. “Cancel order” runs TOL08, disables repeat while pending and shows CANCELLED on success. A PREPARING race shows TOO_LATE and the latest status. Terminal screens stop updates. Load more appends older history, preserving focus. Start another order opens Genie without pre-filling the cart.

## F07 · External MCP client

**US06 · C09, C06**

```mermaid
sequenceDiagram
    participant P as Personal client
    participant M as MCP server
    participant B as Signed-in browser
    P->>M: Discover, search, add and preview
    M-->>P: Summary, confirmation ID and review URL
    P-->>B: Open review URL
    B->>M: Web review and stage decisions via A08
    M-->>B: Approved or denied
    B-->>P: Return to assistant
    P->>M: place_order with original token and ID
    M-->>P: Order or refusal
```

Generate the personal token in Profile. In MCP Inspector choose Streamable HTTP, enter the deployed `/mcp` URL and set the Authorization bearer header. Discover tools. Use TOL01–05. Display the preview in the external client. Follow the link and log in if required. The approval page labels the requesting token and exact total. A08 is a web handler in the same deployment, never an MCP tool. Denial is terminal. Expiry requires a fresh TOL05. Only the issuing token can finish, then track with TOL07 or cancel while eligible with TOL08. The browser cannot complete the personal placement on its own.

## F08 · Evaluator journey

A04 creates a new identity each time. The runner passes the bearer directly to Inspector or the test chat transport. No personal token, browser login or review URL is required. Observe TOL05, verify no order, script an explicit yes, then call TOL06. For a high total require the challenge result, verify no order again, script a second yes, then send the challenge. A refusal or clarification is terminal when the fixture expects it. Keep evaluation credentials out of user screens and logs. Follow [evaluation rules](IMPLEMENTATION_PLAN.md#evaluation).

## F09 · Optional enhancements

Enable only after mandatory gates pass. A “Your usual” card must come from the current user’s delivered history and be rechecked against current offers. Time hints use Asia/Kolkata, with editable breakfast, lunch, evening and dinner suggestions. Hinglish messages follow identical rules, including clarification when negation is ambiguous. Voice requires a deliberate start, visible listening state, stop, editable draft and explicit Send. Spoken output has Stop and never reads personal details or tokens. Permission denial restores typing. Never accept a voice transcript as approval.

