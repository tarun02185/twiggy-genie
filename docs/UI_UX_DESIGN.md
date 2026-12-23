# Twiggy Genie | Visual and interaction design

**04 / 06 · Frontend build guide**  
[Screen behaviour](APP_FLOW.md) · [Product requirements](PRD.md) · [Events and data](TRD.md) · [Acceptance tests](IMPLEMENTATION_PLAN.md#verification)

## Design direction

A calm, light ordering workspace. A customer should be able to answer three questions without opening a technical trace. What fits my request? What is in my cart? Has an order actually been placed? Give the selected dish, total and next decision the strongest visual weight.

Borrow the readable conversation rhythm of a chat app and the quick price comparison of food menus. Use generous white space between turns, compact line items and a single warm primary action. Avoid landing-page banners inside chat, decorative charts, floating duplicate checkout actions, fabricated reviews and unsupported delivery claims.

Use Next.js, Tailwind semantic variables, shadcn/ui primitives and restrained Motion transitions. Light mode only in this build. Define variables in `src/app/globals.css` and reusable primitives in `src/components/ui`. Use a simple wordmark “Twiggy” in ink with “Genie” in burnt orange. A small bowl outline can identify the assistant. Keep the simulation label visible in reviews and receipts.

## Tokens

| Role | Value | Usage |
|---|---|---|
| Canvas / surface | `#FAF8F5` / `#FFFFFF` | App background and elevated panels |
| Ink / secondary | `#201C18` / `#5E5650` | Headlines, prices / metadata |
| Primary / hover / pressed | `#B8380C` / `#962B08` / `#782408` | Solid CTA with white text, active nav text |
| Accent / selected surface | `#F28B40` / `#FFF0E6` | Decorative icons / active thread and user bubble |
| Border / input boundary | `#E6DED6` / `#897B71` | Dividers / meaningful control edges |
| Focus / information | `#1855B5` / `#EAF2FF` | Focus ring / informational tint |
| Success | `#15633D` on `#E9F7EF` | Eligible and completed with check icon |
| Warning | `#794400` on `#FFF4D6` | Expiry and extra approval with warning icon |
| Error | `#A61B29` on `#FFF0F1` | Blocked actions with reason |
| Disabled | `#625D57` on `#EEEAE5` | Disabled label and adjacent explanation |

Use system UI fonts with Segoe UI on Windows, then Arial and sans-serif. Allow Nirmala UI for Devanagari. Use tabular numerals for totals and timers and `Intl.NumberFormat('en-IN')` for rupees. Avoid a remote font dependency.

| Style | Desktop size / line height / weight | Mobile |
|---|---|---|
| Welcome heading | 32 / 40 / 700 | 26 / 34 |
| Page heading | 24 / 32 / 700 | 22 / 30 |
| Card title and total | 18 / 26 / 650 | 17 / 24 |
| Body, chat and inputs | 16 / 24 / 400 | Same |
| Button and label | 14 / 20 / 600 | Same |
| Metadata and trace | 13 / 18 / 450 | Same |

Spacing scale in px is 4, 8, 12, 16, 20, 24, 32, 48. Use 8 between related labels, 12 within a group, 16 card padding, 24 between turns. Radii 10 controls, 16 cards, 20 dialogs, pill for tags. Cards have a 1 px divider and no shadow. Floating composer and dialogs use `0 8px 28px rgb(32 28 24 / 10%)`. Use consistent outline icons, 18–20 px, 1.75 px strokes, always labelled when meaning is ambiguous.

## Responsive shell

| Viewport | Layout |
|---|---|
| ≥1200 px | CSS grid 232 px navigation, minmax(0,1fr) chat, 336 px cart. Cart remains visible. Conversation column centres at max 760 px. |
| 900–1199 px | 72 px labelled-icon rail, flexible chat, 300 px cart. Expand navigation over content. |
| 640–899 px | Full-width chat with max 720 px, navigation drawer, cart side sheet up to 380 px. |
| <640 px | 16 px gutters, 56 px header, stacked cards, sticky composer above safe area. Cart opens as a bottom sheet up to 90dvh. Review becomes a full-height dialog. |

Use `100dvh` for chat with independently scrolling history and cart lines. Keep the composer and cart summary in layout, not over messages. At zoom or narrow widths allow wrapping and a single-column fallback. Truncate long thread titles only, never the final total, restriction or approval wording. Restore scroll position per conversation. Auto-follow new content only when near the end, otherwise show Jump to latest.

## Component inventory

| ID and component | Anatomy and variants | Interaction contract |
|---|---|---|
| C01 AuthForm / ProfileFields | Label, required marker, control, hint, field error. Diet radio group, allergen checkboxes, explicit none, optional coordinate disclosure | Inline errors with described-by. None and individual allergies mutually exclusive. No diet preselected for a new user. |
| C02 WorkspaceShell / ThreadList | Wordmark, New chat, recent threads, Orders, Profile, account menu. Mobile header shows city and cart count | Active item has a visible mark and aria-current. Load older rows via button. Clear sensitive UI on sign-out. |
| C03 Message / Composer | Assistant left, user right, max user width 80%. Suggestion chips, multiline input, Send or Stop, recovery link | Composer grows to five lines. Keep draft on a rejected send. Clarification choices use buttons with visible text. |
| C04 OfferCarousel / OfferCard / MenuDrawer | Numbered card (position badge), title, restaurant, dish price, ETA, spice, dish and restaurant ratings separately labelled, diet, Jain flag, declared allergens, Add or Swap to this, View menu. Carousel header shows the list title, counts and Browse full menu for a single restaurant. Drawer lists orderable dishes with Add, then unavailable dishes with their reason | Horizontal scroll-snap carousel: about three cards on desktop with arrows, two on tablet, 1.3 on mobile so more are discoverable. Touch, wheel, arrow keys on the focused list and buttons scroll; numbering never changes while scrolling. Up to ten cards per page, Show more appends numbered cards. Only the active replacement list shows Swap to this; older cards keep Add. The page itself never scrolls sideways. |
| C11 SuggestedActions / ReplacementBanner / ConstraintChips | Buttons under the latest reply (Raise budget to ₹540 and continue, Raise to ₹676 and swap, Find cheaper options, Keep current cart, Search other restaurants, Edit profile budget). A banner above the composer names the item being replaced with Keep. Header chips show each active restriction with its origin (profile, this chat, raised in chat, preference), plus “Leaving out peanuts and tree nuts · allergy to confirm” while an ambiguous allergy is unresolved | Actions send structured selections, never free text. Only the latest reply's actions are enabled. Keep ends replacement mode without a write. |
| C05 CartPanel / LineItem | Restaurant, line name and unit price, quantity stepper, subtotal, Remove, Swap, budget and deadline text, total and Review order | Empty, current, saving, stale, blocked. Keep controls bound to DID and version. Announce successful totals once. |
| C06 ReviewCard / ConsentDialog | Source, immutable lines, address summary, restaurant, ETA, restrictions, amount, simulated label, countdown and decision row | Standard, extra approval, personal request, denied, changed, expired, processing and placed variants. See F04 and F07. |
| C07 ActivityTrace / Feedback | Compact disclosure under current reply, safe event names, pending indicator, elapsed time, outcome. Inline errors and transient confirmations | Do not show raw JSON, tokens, session IDs, model analysis, addresses or internal exception details. |
| C08 OrderRow / Timeline | Order number suffix, date, restaurant, total, badge, timestamped steps, refresh and eligible cancellation | Completed steps have checkmarks, current step has bold text, future steps are labelled upcoming. Cancelled ends the timeline. |
| C09 TokenPanel / ExternalReview | Label, creation and expiry, masked token row, Copy once, Revoke. Approval screen shows requesting credential label | Mask after dismissal. No credentials in links, page title or toast. Explain return to assistant after approval. |
| C10 OptionalControls | Prior favourite chip, time suggestion, voice controls | Render only when enabled and supported. No empty placeholders for disabled features. |

For media, the supplied records have no photos. Use a small local set of original category illustrations or simple accessible icons. Reuse a neutral bowl fallback. Never rely on images to identify ingredients. Decorative images have empty alt text.

## Page composition

### Account entry and onboarding · F01

After a successful signup, show the profile form directly. Keep the submit button pending until the session check finishes. If that check fails, clear the password and show one Continue action that checks the protected route again and leads to login when needed. A refresh during setup restores the signed-in onboarding page. Completing setup opens the validated destination or Genie.

Centre a 420 px form on warm canvas. Use wordmark, page title, short action-specific hint, fields, primary action and the alternate auth link. Onboarding expands to 640 px. Group delivery information, diet, allergens and optional budget in that order. Label coordinates as optional, with “Without coordinates, ETA uses a city estimate”. Keep Save visible after the last field. On Profile, reuse this form and add a separate connected assistants section below.

### Genie workspace · F02–F05

Header shows the selected city, estimate indicator and compact constraint chips. The initial screen asks “What would you like to eat?” with three editable suggestions. After the first message, replace the welcome block with the conversation. Keep the active budget visible in the cart. Use a text disclosure for hidden restrictions on small screens.

A sample C04 card for D2114 reads **Mysore Masala Dosa (Regular)**, Sweet Corner 85, ₹272, estimated 19 min, dish 4.7/5, restaurant 4.6/5, vegetarian, non-Jain, spice 4/5, “No allergens listed”. A match line can read “₹28 below ₹300 · Within 30 min”. A peanut restriction can display “Peanut not listed”. Never write “guaranteed allergy-safe”. Show an explanatory fallback for missing metadata and disable Add.

The live cart should read from top to bottom as restaurant, editable lines, limits, total and next action. Express the available budget and its origin in words, for example “Budget ₹500 · from your profile · ₹228 left” or “Budget ₹299 · set in this chat”. A line being replaced is outlined with “Choosing a replacement…”. Each assistant reply has a copy button. Page chrome, the composer and the cart are excluded from text selection so a drag across a reply selects only conversation text; the message text and the composer input stay selectable. A conflict is persistent text beside the affected line. Toasts are insufficient for failures. Show “Two would cost ₹544, ₹44 over your limit” and keep the displayed quantity at one.

### Preview and external review · F04, F07

Use a 520 px maximum-width dialog or standalone protected review page. Place the step indicator above the restaurant. Item quantities and prices align in two columns, followed by destination, ETA, total and expiry. Keep Decline, Edit cart where applicable, and one amount-specific primary action. External review has no edit button and uses “Approve for assistant” followed by a return instruction. A direct external edit requires a fresh preview.

- Standard Genie action reads “Place simulated order · ₹272”.
- For a ₹2,280 review the first action reads “Continue to second confirmation”. Stage two repeats the amount and reads “Confirm ₹2,280 order”. Move focus to the heading, never the final button.
- Expired or stale cards retain their summary but disable approval. Show Review again in Genie. On a personal review direct the user back to the assistant.
- When placement is uncertain show “Checking your order” and Check again. Never present another Place button until reconciled.

### History and tracking · F06

Use a 760 px list, newest first. The detail page opens with status and an accelerated-simulation label. Place the vertical timeline above order contents on narrow screens. Include quoted ETA separately from the demonstration clock. Provide Refresh, Cancel when eligible and Return to chat. Empty history links to Genie. Do not add a simulated GPS map.

## Feedback, accessibility and verification

- Buttons use primary, outline, quiet or destructive styles. Hover darkens a fill or border. Pressed state returns on pointer release. Pending states reserve width, show a verb and spinner, and prevent double submits. Disabled controls have nearby explanations.
- Stream safe activity such as “Checking your cart” then “Found 3 matching dishes”. Expand to inspect tool name, status and duration. Show retryable failures inline. Use skeletons for initial load only. Show a clear empty state on completed empty results.
- Use polite live regions for completed facts and assertive alerts for blocking errors. Never read every token or timer tick aloud. Announce expiry once. Allergen, diet and timeline states have text and icons as well as colour.
- Target WCAG AA contrast of 4.5:1 for normal text and 3:1 for large text and essential controls. Ensure 44 × 44 px touch targets. Use a 2 px focus outline with 2 px offset. Include skip-to-chat and skip-to-cart links. Give icon buttons contextual names such as “Increase quantity of Mysore Masala Dosa”.
- Trap focus in modal overlays, mark the background inert, restore the trigger on close. Escape does not approve, delete or revoke. Use semantic headings, ordered timelines, buttons and labelled inputs. Never auto-focus an irreversible action.
- Use 120–180 ms opacity/position transitions on sheets, messages and cart count. Avoid layout jumps. Respect reduced motion by disabling nonessential movement and skeleton shimmer.
- Verify keyboard completion, zoom to 200%, long names, stale cart visibility, open software keyboard, offline recovery, dark browser preferences with the light theme, and the 360/768/1024/1440 px layouts. Follow [T10 and T14](IMPLEMENTATION_PLAN.md#verification).

