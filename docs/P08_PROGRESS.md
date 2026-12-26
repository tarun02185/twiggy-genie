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

## P08.3 · Production release and hosted acceptance

### Release sequence

The release used private `origin/main`, the existing Vercel project, production-only configuration and the same Neon database. The production alias initially resolved to READY `dpl_6sJDcZzyDsNm3DcpxhQWsrhwwnYR` at `cd0dfd1` in Singapore. This remains the original rollback reference. Git integration was disconnected. Each candidate used a fresh Git archive with line-ending conversion disabled, verified against all 340 Git blobs. Only the linked project metadata was added locally. The supplied dataset, handoff boards, private review, operator files and raw evidence stayed outside the deployment source.

- `dd50d9e` passed protected staging checks. [Checks 51981729697](https://github.com/tarun02185/twiggy-genie/actions/runs/51981729697) failed one browser test with a null logo bounding box. The test could match the outgoing Genie navigation while Profile was loading. The candidate stayed off the live alias.
- `c1eec3c` scoped the assertion to the visible Profile header and waited for fonts. The 360 px non-overlap check remains. Local identity Chromium passed 10/10 over two runs. [Checks 51982702523](https://github.com/tarun02185/twiggy-genie/actions/runs/51982702523) passed with 309 Vitest tests and 95 skips, 22 Chromium tests and 19 skips. Promoted `dpl_HBH3uUnp7T5dc5mFJrcUGnYdFpM8` after staging.
- The first production pass exposed a timing issue. Immediately confirming a restaurant switch could close the dialog while the cart was still refreshing after HTTP 409. The cart stayed intact and a delayed confirmation worked. No unauthorized edit, order or critical outage was observed. A seeded Playwright test holding the refresh failed before the fix. `2d9af72` disables replacement during the refresh and when the cart version differs. Local Chromium with the five features enabled passed all 17 welcome and checkout tests using isolated PostgreSQL, real HTTP MCP, a pinned lunch clock and provider fixtures. Lint and types passed.

### Production configuration

Verified the five enabled settings for memory, time hints, Hinglish, live tracking and voice. The model configuration remains Google Gemini 3.5 Flash-Lite and Groq GPT-OSS 120B. No environment edits, database migrations, grants, seeding, service purchases or visibility changes. CI migrations used the disposable PostgreSQL service.

### Initial hosted evidence on `c1eec3c`

All measurements are individual samples in milliseconds from the workstation in India. Browser times include network and rendering where applicable. Provider times come from the application. Synthetic identities used ordinary public flows and simulated orders. No real payments or customer records were used.

- The ₹2,002 order needed two clicks (900 and 2,424 ms). The first created no receipt. Three successful live event streams covered placed, accepted, preparing, out for delivery and delivered. Delivery appeared 149,186 ms after the receipt. Cancellation was unavailable at preparation. The streams stayed quiet for eight seconds after delivery. Reload, order history and exact prior-dish recall passed.
- Review expiry appeared 298,749 ms after the approval button became visible. The server also reported expired. A new review could be declined, preserving the cart and creating no receipt. A ₹544 edit against ₹350 was rejected with the original ₹272 cart intact.
- English and Hinglish searches returned choices. A production Gemini request took 2,963 ms at the provider. English and Hindi speech returned MP3. Synthetic Windows speech was transcribed in 1,494 ms (338 ms provider), recognizing food and amount. Transcription created a draft only. Both voice approval attempts returned 422. Chromium observed actual audio playback after 2,719 ms.
- Both HTTP MCP modes exercised all 11 tools. Browser-issued personal credentials required separate owner approval, supported simulated purchase and cancellation and returned 401 after revocation. Other identities could not access the chat, review or receipt. Sign-out invalidated conversation access.
- The dinner welcome was observed before 23:00 IST on the rollback release. After promotion the automatic welcome correctly used the off-hours heading with three personalized suggestions. A direct dinner request returned ten choices. A timed heading on the new release during a meal window remains a follow-up.

### Final release · 26 December 2026

[Production](https://twiggy-genie-seven-xi.vercel.app) resolved to READY `dpl_A5fWaycaxvw918LxtNJnNPHtMGmt`, target production in `sin1`. Both Vercel source fields matched `2d9af721b92597d901d23da9305f1509a081a7ad`. [Checks 51984304509](https://github.com/tarun02185/twiggy-genie/actions/runs/51984304509) passed lint, type checking, isolated migration, Vitest (309 passed, 95 skipped), build and Chromium (22 passed, 20 skipped). The private catalogue and feature-enabled tests run locally. Seeded local Vitest passed 399 with five live skips. The local production build passed with 31 routes.

The protected candidate served login, a representative dish and Geist with HTTP 200. Signed-out profile access returned 401, an empty transcription request returned 415 and the noncanonical MCP host returned 403. Fresh synthetic token issuance and streamed chat succeeded with Gemini reporting 4,231 ms. Authentication and direct MCP checks used the canonical production URL after promotion. No protection changes were needed.

| Hosted check on the final implementation | Observed result |
| --- | --- |
| Accounts | Browser signup, onboarding, personalized greeting, saved profile edit across reload, sign-out, login and restored conversation passed. Another account received 404 for the conversation. A signed-out read returned 401. |
| Discovery and recovery | English and Hinglish returned offers, streamed tool events and saved language. Expanded tool details showed names and timings. A browser-truncated reply retained the next draft, recovered the result and persisted one prompt across reload. Double-clicking New chat created one conversation. |
| Menu and edits | Ten initial options and ten more, full menu pages of 12, 12 and 1, unavailable rows, Escape focus return, quantity changes and swap passed. Both keeping and replacing a basket worked. A held refresh kept replacement disabled. Releasing it allowed exactly one confirmed replacement. |
| Cart synchronization | On mobile, dropped the committed add response and its recovery read, then released an older read. The warning persisted and manual refresh recovered one item. Another client changed quantity and invalidated the open review. With the next approval held, quantity, edit and send stayed disabled. Exactly one receipt and an empty cart followed, with no obsolete add total. Faults were injected in the synthetic browser only. |
| MCP | Official HTTP client forced fresh discovery and schema checks in legacy and modern modes. Both invoked all 11 tools in 14,347 ms combined. Verified atomic two-item add, rollback on an allergen, diet and budget refusals, switch consent, quantity, swap, removal, preview, invalid confirmation, placement, tracking, cancellation and replay rejection. Missing bearer returned 401. |
| Personal MCP | Generated a token in Connections and dismissed the one-time reveal. A second account could not approve or see the receipt. Early placement returned REVIEW_REQUIRED. Browser approval allowed one ₹272 order. Cancellation, replay rejection, UI revocation and subsequent 401 passed. |
| Checkout and tracking | A ₹2,002 order needed two explicit approvals. No receipt after the first, one after the second. Three HTTP 200 event streams showed Placed, Accepted, Preparing, Out for delivery and Delivered. From receipt display the transitions took 15,197, 45,288, 90,278 and 150,113 ms. Cancellation stopped at preparation. No new stream for eight seconds after delivery. Reload, history and fresh-chat recall matched. |
| Speech | Real Sarvam transcription of synthetic speech recognized food and amount, changed no conversation revision and created no order. Both voice approval attempts returned 422. English and Hindi MP3 responses and Chromium playback passed. |
| Artwork and layout | Browser fetch, MIME type, decode and byte hashes passed for all 92 dish assets, six decorative WebPs and four WOFF2 files. The 46-base and 3,000-offer mapping is local seeded evidence. Inspected hosted screenshots at 360, 390, 768, 1024, 1280 and 1440 px. Fraunces and Geist loaded. No broken visible images, document overflow, hydration errors or blocking overlap observed on sampled screens. |

### Performance and remaining checks

Single final hosted samples, in milliseconds, including network unless labelled otherwise. Welcome 2,289, English 646, Hinglish 821, ordinal add 506, quantity 599, review 533, first approval 914, second 1,431, fresh returning welcome 1,044 and recall 640. A separate Gemini sample reported 1,047 at the provider. English and Hindi speech took 2,598 and 2,321, synthetic transcription 1,656 (340 provider) and playback started in 2,882. These are smoke observations. No P09 scoring or benchmark was run.

One browser search took 19,961 ms. Separate attempts failed to read a welcome response, timed out waiting for chat or exceeded a 15-second wait for the cart panel. Fresh attempts passed. The final deployment's 747 Vercel function records from 17:43:52 to 17:51:52 UTC showed no 5xx. The maximum recorded function durations for chat and cart actions were 1,859 and 495 ms. These records do not identify the cause of the end-to-end delays. Retain the outlier for follow-up.

Manual checks remain for physical phones and microphones, permission dialogs, human speech quality, native recognition, Safari AAC, Firefox, screen readers and native zoom. Provider outage was not forced. Synthetic records follow normal retention. Prior pilot failures 5 and 6, retention and optional history optimization remain open. P08.3 provides a working hosted baseline for a separately authorized P09. The repository remains private and no submission was made.
