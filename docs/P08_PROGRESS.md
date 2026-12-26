# P08 · UI/UX design and frontend integration · progress

The approved inputs are the P08 visual brief and six reference boards (local `P08_HANDOFF/`, untracked), [UI inventory](UI_UX_DESIGN.md) C01–C11, [journeys](APP_FLOW.md) F01–F09 and the [P08 gate](IMPLEMENTATION_PLAN.md#p08). Baseline is `c754e31` (P07.10). P08 reads the account display name on the server. MCP, contracts, policies and transaction paths are unchanged.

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

- The only server edit returns the signed-in user's display name with the browser account (`readBrowserAccount`) for the greeting and rail.
- Test selectors follow the approved wording where the design renames a control (Create account, Welcome back, Save and continue, Your food preferences). See the independent assertion review below.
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

## Original implementation verification log through `f023a68`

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

## Independent review · 26 December 2026

Reviewed the complete `c754e31..f023a68` diff across `369d17e`, `f3b2b2c` and `f023a68`. Reproduced the original flags-off result of 17 passed and 18 skipped. The expanded runs below include the fixes. Raw screenshots, logs and browser probes stay local.

### Findings and reproductions

| Severity | Reproduction and observed impact | Resolution |
|---|---|---|
| High | Add Review Dosa, type “Review my order”, approve ₹100 and hold the decision response. Quantity, Edit cart and Send remained enabled. Changing quantity in another client could leave the old approval visible on refocus. | `9a54c22` locks competing actions during a decision and reconciles review state with the latest cart. The regression checks one receipt and retirement of the old approval. No duplicate order or approval bypass was observed. |
| High | Hold an empty cart read, commit an add, drop its response and the recovery read, then release the old read. The out-of-date warning disappeared while the customer still lacked a verified cart. | `9a54c22` cancels obsolete reads, guards versions and blocks action until refresh succeeds. The mobile test recovers the committed quantity. |
| Medium | Complete the typed checkout above. “Added Review Dosa. Total ₹100.” remained alongside an empty cart. | `9a54c22` clears obsolete notices on newer actions, snapshots and checkout. Mobile feedback is available with the sheet closed. |
| Medium | Delay chat acceptance and edit the next draft. The accepted event erased the edit. At the 20-to-21 turn boundary the UI also offered an empty earlier page. | `9e484a0` preserves subsequent input and tracks exhausted history. Tests cover 21 chats, reload, unique turns and less than 3 px of anchor movement. |
| Medium | Double-click New chat with the create response held. Two creation POSTs were issued. | `2ceccd3` disables repeated creation while pending. Cutting a separate reply stream after acceptance also confirmed recovery with one submission and one saved prompt after reload. |
| Medium | At 640×400 the enabled transcript had 138 CSS px. At 360×800 the first welcome card began below the fold. Narrow recording and account controls crowded adjacent actions. | `adf157a` increased the transcript to 242 CSS px, brought the first card to about y=682, centred the empty welcome when suggestions are off and kept controls and provider disclosures available. |
| Medium | Escape from Browse full menu lost the trigger. A fast mobile review could lose heading focus as the sheet closed. Start recording while Listen is pending to expose competing playback. | `9e484a0` and `adf157a` restore focus, cancel obsolete menu and speech requests and handle reduced motion. `2ceccd3` adds Skip to cart and keeps the ticking review outside the live transcript. |
| Low | A fresh enabled welcome produced three extra browser cart view requests alongside the streamed snapshot. | `9a54c22` reuses the streamed cart. The final probe counted zero extra views. Refresh still runs on focus, reconnect and incomplete results. |

### Contract and test review

- The server change in `f3b2b2c` uses the same verified session and user/session IDs as `readBrowserPrincipal` for the owner-scoped profile lookup. It trims the signed-in name for display without a second account lookup. The identity test checks the first name in the greeting and full name in navigation. No API, bearer, evaluation token, MCP, authorisation or migration change was needed.
- Reviewed the original test edits against the pre-P08 journeys. Renamed controls, sheet opening and selection positioning follow the design. An accessible line name alone could mask missing visible quantity, and the revised budget copy omitted source information. Added visible quantity and restriction-chip assertions. Retained held-key, lost response, external consent, two-stage approval, replacement, native selection and order tracking checks.
- Local Chromium used an isolated PostgreSQL `_test` database and real HTTP MCP. Language and speech providers and microphone input were fixtures. Network delays, dropped replies and interrupted streams were injected in Playwright. No paid or hosted calls were needed.

### Independent verification

| Local check | Result |
|---|---|
| ESLint, TypeScript, production build with database variables cleared | Passed, 31 routes |
| Vitest with isolated PostgreSQL | 396 passed, 5 skipped across 37 passing and 2 skipped files |
| Chromium with optional features disabled | 22 passed, 18 skipped |
| Follow-up check of the exact “Up to ₹150 · this chat” label when a tighter budget blocks approval | Passed in both modes after strengthening the assertion |
| Chromium with memory, time hints, Hinglish, tracking stream and voice enabled at 13:00 IST | 39 passed, 1 skipped (voice-off case). Includes Hinglish voice to receipt, two approvals over ₹2,000, hidden-tab tracking and sign-out cleanup. |
| axe-core WCAG A/AA checks in Chromium | Zero violations in 31 screen and viewport checks per mode, 62 checks total |
| Responsive and keyboard | Inspected rendered screens across 360, 390, 640, 768, 1024, 1280 and 1440 CSS px. Checked composer, cart and menu focus, profile tabs, approval heading and text selection. The 640×400 viewport simulates 1280×800 at 200% zoom. |

### Release assessment

Local P08 checks passed. The candidate is ready for authorised hosted verification. Release sign-off remains open pending that gate. Real microphones and permission prompts, live providers, manual screen reader use, native browser zoom, Safari and Firefox remain unverified. Missing illustrations retain the approved fallback. No dependency, infrastructure or artwork changes in this review. No push, CI run, deployment or P09 work.

## P08.2 · Dish artwork and visual polish

### Artwork and catalogue

Visually compared the eight supplied sheets with the prompt guide and checked the labelled contact sheet against all six existing dishes. All 40 new servings matched their intended positions. The sheets had real alpha, some faint background noise and uneven spacing. A fixed grid would have clipped several rims and handles. Measured each silhouette, cleaned low-opacity noise, retained openings in the handles and exported proportional transparent WebPs with narrow padding and 176 px wide thumbnails. The six original pairs are unchanged. No regeneration was needed.

| Check | Local result |
|---|---|
| Canonical dish bases | 46 of 46, including separate triangular Masala Dosa and rolled Mysore Masala Dosa |
| Seed offers | 3,000 of 3,000. A separate read of the isolated PostgreSQL seed matched every ID and name, including 91 Coastal offers, 77 with a second suffix. |
| Missing, duplicate or incorrect artwork | None found across 46 labelled illustrations and their matching thumbnails |
| Optimized dish assets | 92 WebPs, 2,493,966 bytes including thumbnails. Largest file was `fish-fry.webp` at 50,194 bytes. The three non-dish pairs are excluded. |

Run `npm test -- tests/unit/dish-art.test.ts --silent=false --reporter=verbose` to print the counts and sizes. The asset check always runs. The offer check uses the same validated CSV and JSON input as the seed command and skips when the local dataset is absent. The tests compare the resolver to the canonical recommendation table, check file hashes and compare decoded thumbnails with their full-size counterparts. Visual review establishes the subject of each illustration.

### Presentation

- Only the display resolver maps names to local artwork. Regular, Large, Combo and Special variants share a base. Veg Thali (Coastal) also resolves with a second suffix. The original offer, visible qualifiers, dietary metadata and scoring stay intact.
- The first welcome card loads eagerly. Other dish images use browser lazy loading. Cards fit the full serving within the reserved field. Failed loads and unknown dishes use the decorative bowl and sprig fallback. A Playwright regression holds and aborts image requests, checks the field geometry and compares requests with the three rendered cards.
- Menu rows, carts, both review paths and both receipt views use small assets. The tiffin and preparation pot remain in their original locations. At 360 px a narrower review thumbnail keeps the quantity beside a long name. Multi-portion lines put the subtotal below the description on phones.
- Inspected local Chromium captures at 360, 390, 768, 1024 and 1440 CSS px. Checked available and unavailable menu rows, cart sheets and panels, approval, chat receipts and order detail. No broken visible images or page overflow in 28 seeded journey captures. A separate ₹2,860 personal review passed axe WCAG A/AA checks at all five widths. Local evidence stays under `reports/p08-2/`, including `contact-sheet.png`.

### Local verification

Chromium decoded all 92 WebPs in a separate check of transparent corners and outer edges. The application requested three dish files on the sampled welcome screen. The full Hyderabad journey through order detail requested five distinct dish illustrations and five thumbnails, plus the tiffin and pot.

ESLint, TypeScript and the 31-route production build passed. Vitest passed 399 tests with five opt-in live tests skipped. Browser tests used isolated PostgreSQL, real HTTP MCP, fixture language and speech providers and simulated microphone input. With all five optional features enabled, Chromium passed 40 tests and skipped the voice-off case. The subsequent mobile multi-portion adjustment was checked on the personal review at all five widths. The final flags-off run passed 22 tests and skipped 19.

No backend, dependency or migration changes. No push, remote CI, deployment, live provider calls or P09 work. Hosted, physical-device and cross-browser verification remain outside this local pass.
