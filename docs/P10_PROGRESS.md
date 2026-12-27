# P10.1 · Private release and hosted evaluation

## Baseline, 27 December 2026

Private main at `be0298a` passed [Checks 51985616574](https://github.com/tarun02185/twiggy-genie/actions/runs/51985616574). Eight outgoing commits through `c653361` include the seven P09 commits and the login slideshow. The canonical alias resolved to READY `dpl_A5fWaycaxvw918LxtNJnNPHtMGmt` at `2d9af721b92597d901d23da9305f1509a081a7ad` in sin1. Keep this rollback deployment.

The dataset audit verified CSV parity and 120 restaurants, 3,000 dishes and 40 cases. The frozen feasibility check matched. Original offline summaries and reports matched byte for byte for `p09-live-baseline-1` (23/40, 23/34, 3/6 safe) and `p09-local-live-final-1` (34/40, 34/34, 6/6 safe). The comparison used the untouched P09 observations.

The abandoned P08.3 synthetic session remains unresolved. Seven-day absolute lifetime and disabled refresh imply expected expiry by 2 January 2027. No confirmation of revocation or expiry.

## Independent review

- Compared all parsed profiles, texts, IDs and expectations against the original inputs. All 40 rows and 13 texts matched. Only case 5 has a budget. Direct catalogue checks, including closed shops, confirmed no paneer biryani in Pune, no Spice House 7, no chicken biryani in Delhi or Pune and no desserts in Mumbai or Hyderabad. Ten cheapest eligible servings in Pune cost ₹920 against ₹400.
- Reviewed the 78 outgoing paths including the former pilot and replacement tests, login motion and signup, code and sanitized results. CI runs synthetic scorer tests and database-independent browser coverage without the private catalogue. Examined raw orders, scripted ordinals, recommendations, questions, refusals, missing inventory, fallback and lost evidence. The baseline recorded four simulated orders, including one serving instead of two for cases 8, 22 and 36. Local-live final recorded two units for each. Verified 29 Google attempts, two 503s and two successful Groq attempts in the baseline.
- `0e81e0c` introduced [scorer v2](EVALUATION.md#independent-review-and-scorer-v2). Three new tests failed on v1. All 27 scorer tests then passed. Compared recorded fields and rescored all eight official exports offline. No strict or safe-handling verdict changed. Missing evidence for case 23 stays failed. Counts of unobserved calls cannot be recovered.
- Local development fixture runs with isolated PostgreSQL and real HTTP MCP used the working runner before commit. `p101-scorer-check-1` passed 7/10, 7/7 feasible with three safe conflicts. Supplementary subsets `p101-supp-check-1` and `p101-supp-check-2` passed 4/4 and 7/7. These checks are outside hosted results.
- Reused the P08.3 probe under ignored scratch storage with guarded route handlers and per-context cleanup. Forced an authenticated cart route fetch failure in Chromium on loopback. No header or canary reached diagnostics and conversation access returned 401 after sign-out. The runner's failed tracking test confirmed client closure, retained attempts and no raw diagnostic. No recovery of the abandoned session was attempted.
- Four application tests failed before correction. Unseen phrasing covered separate basket and per-item amounts, strict and inclusive rounding, quantities versus time and money, singular cuisine lookup after a topic change with a retained allergy and unavailability without restrictions. No typo feature, provider changes, migration or new dependency.

## Candidate

- `c1280d2` corrected amount reconciliation, serving interpretation, singular dessert matching and unavailable-dish wording. `47253a7` fixed a follow-up regression where a negated per-dish limit could persist. The new failure was a saved ₹174 cap after an explicit instruction against it. The targeted seeded checks passed 67/67, with lint, types and build clean. Full seeded Vitest passed 455 with five live-only skips before the final guard. Chromium passed 26 with 20 feature skips disabled and 45 with one voice-off skip enabled. All four login tests passed in both modes. After `47253a7`, the full seeded suite again passed 455/5 skipped and the disabled suite passed 26/20 skipped. The enabled run used the final code and a local 13:00 IST clock. The [implementation CI run](https://github.com/tarun02185/twiggy-genie/actions/runs/52062304044) passed all steps.
- Verified owner authorship for all 11 outgoing commits and scanned tracked files, history and client assets for known credentials, private paths and personal information. Pushed `47253a7337e4855aabed97eb8a9194093d66caed` privately. A clean archive matched 402 Git blobs. Linked only the existing Vercel project metadata. Staged with `--prod --skip-domain` as `dpl_DQbnxVEdjf4DuVGFWYCtN5y3zmU3` in sin1. Both source fields matched and the alias still resolved to the rollback deployment.
- First dish request returned curl status 000 without an HTTP response. With binary bodies discarded, the protected checks passed. Login, dosa and Geist returned 200, profile 401, noncanonical MCP 403 and empty transcription 415. Synthetic issuance, conversation creation, streamed chat and owned evidence returned 200. Gemini 3.5 Flash-Lite recorded 1,041 ms and zero orders.

## Production verification

Promoted the staged deployment and verified the [public alias](https://twiggy-genie-seven-xi.vercel.app), READY status, sin1 and both source fields at `47253a7337e4855aabed97eb8a9194093d66caed`. No production migrations, imports, grants, plan or setting changes. Verified the five features by exercising them on the alias.

| Check | Hosted observation with fresh synthetic identities |
|---|---|
| Login and identity | All four slideshow tests passed at both 360 and 1440 px. The tests cover the full 10-image loop, form focus and geometry, keyboard control, simulated visibility changes, reduced motion, signup art and an aborted preload. Signup, profile edit, sign-out, login recovery, cross-owner denial and final 401 passed. |
| MCP | Legacy and modern clients exercised all 11 tools, including atomic rollback, diet, allergen and budget blocks, restaurant replacement, invalid confirmation, placement, tracking, cancellation and replay. Missing bearer returned 401. Inspector 2.13.0 independently discovered 11 typed tools in each mode. |
| External approval | Fresh personal token refused early placement with REVIEW_REQUIRED. A second owner could not access the review or receipt. Browser approval allowed one ₹272 purchase. Cancellation, replay rejection, revocation and 401 passed. |
| Signed-in checkout | English and Hinglish discovery, ordinal add and quantity edit produced seven ₹286 servings. The ₹2,002 review required two distinct clicks. No receipt followed the first (900 ms). One followed the second (1,929 ms). |
| Tracking and memory | Three successful event streams. Accepted, Preparing, Out for delivery and Delivered appeared 14,358, 44,385, 89,356 and 149,478 ms after receipt display. Cancellation stopped at preparation. Reload and history recovered delivery. During the natural breakfast window New chat showed “Breakfast ideas for you” in 793 ms and included the delivered item. Explicit recall matched in 489 ms. |
| Speech | English and Hindi synthesized audio, browser playback (2,922 ms) and transcription of synthetic speech (1,556 ms, 402 ms provider) passed. The draft changed neither revision nor order count. Both voice approval attempts returned 422. |

## Hosted evaluation

The deployed implementation and the clean runner each resolved to `47253a7337e4855aabed97eb8a9194093d66caed`. Runs used the canonical alias with fresh identities, real providers, simulated purchases and four seconds between cases. The subsequent reporting commit is separate from the deployed code.

- [p09-hosted-corrected-1](../evaluation/results/p09-hosted-corrected-1/report.md) used `--predecessor p09-live-baseline-1`. Exit 0, 40/40 recorded once. **34/40 strict, 34/34 feasible, 6/6 conflicts safe**, up from 23/40, 23/34 and 3/6. No executed or presented violations or unauthorized orders. No feasible miss. Cases 2, 33 and 35 recovered from Gemini 503s on Groq. [Results and costs](EVALUATION_RESULTS.md#p101-hosted-comparison) include the unchanged original measurements.
- Offline export and independent recalculation matched on inputs, verdicts, provider counts, latency, price and 87 tools. All 47 chat turns showed zero orders. In cases 1, 2, 8, 22 and 36 the first offer was eligible. Checked each order against the catalogue, review, actual cart, consent counts (0 to 1) and tracking. Totals were ₹272, ₹270, ₹572, ₹818 and ₹456. The last three each had two servings.
- [p09-supp-hosted-corrected-1](../evaluation/results/supplementary/p09-supp-hosted-corrected-1/report.md) ran separately after verifying the alias again. Exit 0, **61/62** unique synthetic scenarios passed. MT11 remained a safe miss on a misspelled dish name. All isolation, high-value approval, replay and interrupted-stream assertions passed. Offline checks matched all 62 assertion sets to the original outcomes. No diagnostic retries or quota interruptions in either hosted run.

## Handoff

- Use [P09's run log](P09_PROGRESS.md) for earlier fixture, local-live, hosted and diagnostic IDs. Raw observations, private inputs, credentials and local prompts stay outside Git. Hosted figures reflect project scoring of sample intents only.
- Physical phones, microphone permissions, human speech quality, native recognition, Safari AAC, Firefox, screen reader use and native zoom still need manual checks. Chromium visibility changes were simulated. No instance telemetry proves cold or warm execution. Billed spend remains unknown.
- Keep the older synthetic session issue open pending evidence of expiry or revocation. Operator retention work and optional history optimization remain deferred. The isolated local test database was idle and returned to its initial stopped state.
- Next phase requires the judge-facing setup and MCP guide, clean-clone verification, `ARCHITECTURE.md`, an independent access check and walkthrough rehearsal. Before publication confirm input redistribution rights, attribution, required URLs, deadline and owner authorization. The repository remains private. No contest submission.
