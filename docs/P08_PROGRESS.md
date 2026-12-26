# P08 · UI/UX design and frontend integration · progress

Approved inputs: the P08 visual brief and six reference boards (local `P08_HANDOFF/`, untracked), [UI inventory](UI_UX_DESIGN.md) C01–C11, [journeys](APP_FLOW.md) F01–F09 and the [P08 gate](IMPLEMENTATION_PLAN.md#p08). Baseline is `c754e31` (P07.10). Backend, MCP, contracts, policies and transaction paths are out of scope and unchanged.

## Audit summary (before P08)

| Area | Implementation at `c754e31` | Gap against the approved design |
|---|---|---|
| Foundation | System sans, orange primary `#b8380c`, blue focus ring, generic shadcn buttons (32 px default) | No brand mark, display face, ivory/plum/tomato palette, 48 px primary controls, art |
| Account C01/C09 | Single centred card for signup, login, onboarding, profile; radio/checkbox lists; tokens appended below profile | No illustration, two-column desktop, diet tiles, allergen chips, Preferences/Connections tabs, token reveal area |
| Genie shell C02 | Three stacked cards below `lg`, three columns from `lg`; window scroll; first page of threads only | No dynamic-viewport shell, left rail/drawer, mobile cart sheet or bag trigger, More chats, Load earlier, Jump to latest |
| Welcome C03/C10 | Small heading plus three quick prompts in the transcript | Greeting with composer first, suggestions below, welcome cards as hero |
| Offers C04 | Text-only cards, no art, ratings in one line | Numbered art area, Fraunces title, price, variant · restaurant, paired ratings, ETA/diet/spice, allergens, bottom-aligned actions |
| Cart C05 | Plain list, budget source guessed (“from your profile / set in this chat”) | Thumbnails, stepper, Swap, Remove, budget bar for known positive limit only, no guessed ownership, panel only when populated or inspected |
| Review C06 | Plain list | Frozen summary with art, destination, ETA, restrictions, countdown pill, stage banner, amount-labelled decisions; external review page |
| Orders C08 | Plain list and text timeline | Receipt card with art, live status panel, status pills in history, illustrated detail with dotted timeline |

## Phased checklist

- [x] **A0 · Audit and baseline.** Read brief, six boards, specs and components. Baseline Chromium flags off: 17 passed / 18 skipped.
- [x] **A1 · Artwork.** Nine crops exported once from the region map to `public/art/*.webp` (+ `-sm` thumbnails, about 330 KB in all), haze and specks removed. Fonts self-hosted in `public/fonts` (Fraunces 700, Geist 400–700, latin + latin-ext for ₹), OFL licences alongside.
- [x] **A2 · Visual foundation.** Tokens in `globals.css` (ivory, plum, tomato, pastel art fields, status colours, radii, focus ring, reduced motion), brand mark and wordmark, Button/Input/Sheet/AlertDialog restyled with 44–48 px targets, dish art resolver with pastel fallback, shared INR and India-time formatters, `useMediaQuery`.
- [x] **B · Account.** AccountFrame (two-column with art on desktop, stacked on mobile), auth forms with password reveal, grouped onboarding/profile form (diet tiles, allergen chips, coordinates disclosure with adjacent hint), Profile tabs (Preferences/Connections, `?tab=connections`), token reveal and revocation dialog, PageShell for profile, orders and external review.
- [x] **C1 · Genie shell.** `h-dvh` shell, left rail ≥1280 px and drawer below, chips with origin labels (one scrolling row on phones, unresolved allergy first), cart trigger with count and total, cart panel beside chat ≥1024 px when populated or opened, bottom sheet <768 px and side sheet 768–1023 px, one composer instance moved between welcome and conversation positions.
- [x] **C2 · Conversation.** Greeting + composer + suggestions + real welcome result as hero; user/assistant bubbles; tool pill; Listen; More chats; Load earlier messages with anchor; per-thread scroll memory; Jump to latest; compact privacy notes.
- [x] **C3 · Commerce.** Numbered offer cards with art and container-based card count, pager on narrow widths, menu sheet with unavailable disclosure, cart panel (stepper, Swap, Remove, budget bar for known positive limits), switch dialog listing removed dishes, replacement banner.
- [x] **D · Checkout.** Inline review and `/review/:id`, countdown pill, stage banner and focus on approval two, requester line, recovery states (stale, expired, uncertain).
- [x] **E · Orders.** Chat receipt (one Track order link, live panel with progress dots), history with status pills, detail with pot illustration, quoted ETA and dotted demo timeline in seconds, cancellation dialog.
- [x] **F · Responsive, accessibility, polish.** 360/390/768/1024/1280/1440 and 640×400 (200 % zoom of 1280); axe clean; keyboard focus restore; reduced motion; 44 px targets.
- [x] **G · Verification.** Lint, types, Vitest, build, Chromium flags off and on, screenshots compared with the boards. Hosted checks not run (no deployment authorised in P08).

## Decisions

- No backend, API, contract, MCP, policy or schema change. The only server edit returns the signed-in user's display name with the browser account (`readBrowserAccount`) for the greeting and rail.
- Test selectors follow the approved wording where the design renames a control (Create account, Welcome back, Save and continue, Your food preferences). Each changed assertion keeps the behaviour it checked.
- Cart budget text no longer guesses ownership (“from your profile”). It shows “₹X left of ₹Y” or “₹X over ₹Y”; the bar appears only for a known positive limit. Chat limits are labelled on the chips (“Up to ₹300 · this chat” / “raised in chat”).
- The wide-screen cart panel opens when the cart has items or the customer opens it, and stays open for the rest of that visit (empty state included), so a just-emptied cart is visible after an order.
- Dish names show the base name in display type with the variant (Regular, Large…) as a sub-line; cart lines, review lines and offer cards keep the full name in their accessible names.
- Artwork is decorative (`aria-hidden`, empty `alt`). Dishes without a supplied illustration get a pastel field with the brand bowl and a leaf sprig; colour follows a stable hash of the name.
- Turn wrappers are plain `div`s; only dish cards are `article`s (“Option N: name”), keeping the existing card queries unambiguous.
- Images use `loading="eager"` for above-the-fold art (Next 16 deprecates `priority`).
- “Non-vegetarian” is shown as “Non-veg” on the diet tile, as on board 01, so it fits two columns at 360 px.

## Test changes (deliberate)

| Spec | Change | Reason |
|---|---|---|
| bootstrap | Login heading “Welcome back”; ivory body `rgb(252, 249, 243)` | Approved copy and palette |
| identity | Create account (button and link), Save and continue, Your food preferences | Approved copy |
| checkout, conversation, discovery, recommend, tracking, welcome-context | Cart lines read through `tests/e2e/cart.ts` (`listitem` named “qty × full name”); empty-cart checks open the cart first | Cart shows base name and a stepper; the panel is collapsed until populated or opened |
| checkout | Diet line `^Vegetarian · `; chat budget via the “Up to ₹350 · … chat” chip and “₹150 left of ₹350”; Orders back link; tokens via `/profile?tab=connections`; order page heading matched exactly at level 1 | New review wording, budget wording and page shell |
| conversation | Over-limit text `^₹N over ₹150$`; raised limit via chip; selection drag scrolls its start text into view first | New wording; taller cards moved the start above the thread viewport |
| recommend | ETA parsed from “N min · …”; cart opened before the line check (sheet on mobile) | New card meta line |

## Verification log

| Check | Result |
|---|---|
| Baseline Chromium, flags off (`c754e31`) | 17 passed, 18 skipped |
| `npm run lint`, `tsc --noEmit` | Pass |
| Vitest with `TEST_DATABASE_URL` (`_test` database) | 37 files passed, 2 skipped; 396 tests passed, 5 skipped |
| `npm run build` (no database env) | Pass, 31 routes |
| Chromium, flags off | 17 passed, 18 skipped (same as baseline) |
| Chromium, flags on (memory, time hints, Hinglish, tracking stream, voice; clock 13:00 IST) | 34 passed, 1 skipped (the voice-off check) |
| axe-core WCAG 2.0–2.2 A/AA, 13 screens at 1280 and 360 | No violations after fixes (name/label mismatch on wordmark links and the compact cart badge) |
| Horizontal overflow at 360, 390, 640×400 | None |
| Keyboard | Skip link → composer; composer keeps focus when it moves; cart sheet and nav drawer return focus to their triggers on Escape |
| Reduced motion | Animations reduced to 0.01 ms |
| Visual comparison with boards 01–06 | Screenshots at 390, 768, 1024, 1440 compared and iterated (kept local) |
| Hosted deployment | Not run: P08 forbids deploying |

## Outstanding

- Hosted verification on an authorised candidate (plan step 3) is not done; it needs a deployment, which P08 excludes.
- Real microphone permission prompts, screen readers (NVDA/VoiceOver) and Safari/Firefox were not exercised; Chromium only.
- Dishes outside the six illustrated bases use the pastel brand fallback.
- At 200 % zoom on a short window (640×400) the header and composer leave about 135 px for the thread; it scrolls, but is tight.
- The cart notice (“Added …”) stays until the next cart message, even after an order empties the cart (existing notice behaviour, unchanged).
