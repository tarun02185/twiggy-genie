# Interface and interaction design

The interface keeps three decisions separate. A recommendation shows what fits. The cart shows the last accepted edit. A review asks for approval of an exact, temporary snapshot. Only a committed order gets a receipt.

[Ordering journeys](APP_FLOW.md) · [HTTP payloads](BACKEND_SCHEMA.md#http) · [Component source](../src/components/)

## Account entry

[Login](../src/app/login/login-slideshow.tsx) rotates ten dish illustrations, holding each for 2.5 seconds before a 650 ms upward transition. The artwork pauses in a hidden tab and stays still with reduced motion. It has no playback control. Waiting for an image leaves the form in place. Signup uses a static tiffin.

**Create account** signs the customer in. Onboarding asks for city, address, diet and a positive selection of allergens or None. Coordinates and the default budget are optional. A blank budget removes the ceiling. Zero is a real limit. Submission errors keep the form editable.

[Profile](../src/components/account/profile-tabs.tsx) keeps Preferences and Connections in separate tabs. Save changes checks the profile revision. A competing edit requires a reload. Connections shows a new token once and asks for confirmation before revocation. Signing out ends the web session. Revoke a personal token separately.

## Workspace layout

The [Genie workspace](../src/components/chat/discovery-workspace.tsx) uses the same conversation and account cart at every width. The [breakpoints](../src/lib/use-media-query.ts) change how customers reach them.

| Viewport width | Navigation | Cart |
|---|---|---|
| Below 768 px | Navigation drawer | Bottom sheet |
| 768–1023 px | Navigation drawer | Right sheet |
| 1024–1279 px | Navigation drawer | Side panel when open |
| 1280 px and above | Persistent rail | Side panel when open |

- **New chat** keeps the cart and starts fresh conversational context. **More chats** pages through older conversations. Orders, Profile and Sign out remain accessible in navigation.
- **Load earlier messages** preserves the reading position while older turns load. **Jump to latest** returns to the current exchange. Scrolling through a previous list leaves the active numbered choices unchanged.
- **Message Genie** accepts an editable draft. Suggestions can start a request. The UI clears accepted input while retaining newer edits. **Stop** interrupts the stream. [Recovery](APP_FLOW.md#5-interruption-and-recovery) explains how to check the outcome of an interrupted edit.
- Active constraints and follow-up actions sit alongside the conversation. A pending restaurant switch, budget change or cancellation has its own meaning. Its answer cannot authorize checkout.

## Comparing offers

[Offer cards](../src/components/chat/offer-carousel.tsx) pair a dish with a specific restaurant, price, ETA, ratings, diet, spice and declared allergens. A reason can explain a recommendation. An empty allergen list means none declared. Ingredients and cross-contamination cannot be independently verified.

**View menu** starts a numbered list in chat. **Browse full menu** opens a separate [drawer](../src/components/chat/menu-drawer.tsx) with paging and reasons for unavailable items. Browsing the drawer keeps chat numbering intact. Closing it returns focus to the trigger. A replacement keeps the original quantity, so an eligible single serving can still exceed a cart limit.

Dish illustrations are decorative. [Artwork selection](../src/lib/dish-art.ts) maps known dish bases to full and small WebPs and supplies a fallback. The text identifies the actual offer. [Geist and Fraunces](../public/fonts/) are served locally.

## Editing and deciding

| Surface | What the customer sees | How to recover |
|---|---|---|
| [Cart](../src/components/chat/cart-panel.tsx) | Quantity controls, remove, swap, subtotals, total, ETA and blocked lines. Review needs a current, eligible basket. | Refresh a stale cart. Remove incompatible lines or revise the relevant restriction. |
| Restaurant switch | The dialog lists what will be removed. Replace cart waits for a current cart version. | Keep the existing basket or close the dialog. A stale proposal needs another action. |
| [Order review](../src/components/checkout/review-card.tsx) | Frozen items, destination, total, expiry, simulated-order notice and approval stage. On small screens the cart sheet closes for the inline review. | Decline keeps the cart. After expiry or edits, review again. If the response is unclear, check the review and Orders. |
| Second approval | Above ₹2,000 the first approval places nothing. Focus moves to the next stage with the amount repeated. | Confirm again with a fresh action or decline. |
| External review | The account owner sees the requesting connection on the protected review page. | After approval, return to the original client to finish placement. |
| [Receipts and Orders](../src/components/orders/) | Order-specific status, history, tracking and early cancellation. The history list is a snapshot. | Refresh status after connection loss. Confirm cancellation before preparation begins. |

## Optional features and accessibility

With memory or time hints enabled, an empty chat can show up to three [welcome suggestions](Twiggy_Genie_Recommendation_Design.md). Roman-script Hinglish supports follow-ups while transaction amounts stay visible. Tracking reconnects across stream windows. With streaming off, the tracker polls and permits manual refresh.

Recording is deliberate. Stop to obtain an editable transcript or discard it. Sending a voice draft cannot approve checkout. Listen plays a summary of an owned reply on request. Typing and visible controls remain available when microphone or playback fails.

[Chromium journeys](../tests/e2e/) cover login motion, keyboard interaction, narrow viewports, recovery and checkout. Automated checks have limits. Physical-device keyboards, real microphone permissions, speech quality, Safari, Firefox, screen-reader behaviour and native zoom still need manual verification.
