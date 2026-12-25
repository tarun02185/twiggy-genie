# Twiggy Genie | English, Hinglish, live tracking and voice

**Implementation handoff for Claude or Codex · P07.7–P07.9 · 25 December 2026**

Implement these three phases in the existing Twiggy repository in the order below. Start with the small chat correction, continue through voice and stop before P07.10. This document defines the work. It makes no claim that the changes have been deployed or tested.

| Order | Deliverable | Definition of done |
|---|---|---|
| First fix | Remove the unwanted message-copy control and check native selection | Copying selected chat text excludes the cart and sidebar. |
| P07.7 | English and Roman-script Hinglish | Gemini handles both languages directly. Groq is a bounded fallback. The same commerce checks protect both. |
| P07.8 | Live tracking inside chat | One receipt card updates from the real tracking tool and recovers after disconnects. |
| P07.9 | Voice input and output | Speech creates an editable draft. A customer can listen to a short reply. Voice cannot approve checkout. |
| P09, later | Evaluate Gemini in both languages | Defer the full evaluation and evidence-based prompt tuning. Skip a Gemini-versus-Groq benchmark. |

**Priority under time pressure.** Skip provider comparisons, separate translation, new infrastructure and visual redesign. Retain functional smoke tests and safety regressions. Work in small, independent changes so an unavailable speech service cannot disable typed ordering.

## 0. Start from the current repository

- Read repository instructions, the six specifications, the latest progress entry and the P07.6 changes in the actual checkout. Inspect the working tree before editing. Preserve ongoing work and verified cross-platform recommendation behaviour. Do not reset to an older commit.
- Locate the existing provider registry, intent validator, workflow controller, message renderer, checkout challenge, order simulator and MCP client. Extend them. Keep Next.js on Vercel, Neon PostgreSQL and the existing authenticated MCP endpoint.
- Use the current install and test scripts. Capture baseline failures. Use isolated test accounts and a seeded test database. Never seed synthetic orders into customer accounts.
- Leave the six original specifications, organizer brief and dataset untouched. Record changes, checks, flag states and unresolved conflicts in the existing progress log. Reconcile the six specs during P07.10. Functional controls belong here. Visual polish stays in P08.
- Respect the existing authorization for repository operations. This handoff does not authorize production changes, paid upgrades, new public deployments or disclosure of credentials.

### First fix — remove message Copy and preserve native selection

The reported screen shows “View menu at Dragon Point 62”, an assistant reply, a menu carousel and a small overlapping-squares icon at the right of the reply. The icon appears near the question and copies the answer. **Remove the chat message Copy button entirely.** Do not move it, change its target, hide it only on mobile or add another prompt-copy button. This supersedes the earlier UI requirement for a Copy button on each reply. Keep unrelated controls such as the one-time personal MCP token Copy action.

1. Remove the message action, tooltip, dead handler, keyboard focus stop and empty layout space. Retain ordinary text selection for both user prompts and assistant responses, including keyboard and mouse copy.
2. Reproduce the original selection issue before changing layout. Inspect the selected range, DOM order, styles, clipboard handlers and drawer transitions. A screenshot cannot establish that two elements share a container. If the prior selection fix already works, preserve it.
3. When a drag begins in chat, selection must stay within the conversation area and exclude the cart, navigation, composer draft and unrelated controls. Keep editable inputs selectable. Avoid page-wide clipboard overrides or blanket selection disabling. If a fix is needed, scope it to the selection origin and affected surfaces.
4. Verify a partial phrase, a complete prompt, an assistant reply and a drag across a prompt and reply. Copy with Ctrl/Cmd+C and check the actual pasted text against unique sidebar and input markers. Repeat with the desktop cart visible, mobile cart closed, and immediately after the menu drawer closes. Check native context-menu copy manually if automation cannot access it.

**Separate screenshot regression.** After the Dragon Point 62 menu, “add the 1st one” elicited “Which dish do you mean?” Reproduce this on the current build. If still present, fix resolution against the active visible list as part of P07.7. With an eligible current first item and no blocking decision, add that exact ID once. Without a current list, clarify. Do not hardcode a dish or assume that the screenshot is from the latest build.

## 1. P07.7 — One language workflow

### Provider decisions

| Responsibility | Implementation choice |
|---|---|
| Primary model for both English and Hinglish | Gemini 3.5 Flash-Lite, configurable ID `gemini-3.5-flash-lite` |
| One fallback for transient provider failures | Groq `openai/gpt-oss-120b`, using the existing Groq adapter |
| Language handling | Read the original sanitized message directly. No translation model, English rewrite, second interpretation pass or language-based provider selection. |
| Action authority | The existing server controller validates proposals, resolves references and calls allowed tools over real MCP HTTP. |
| Reply authority | Use verified tool results for transactional replies. Generate short open-ended text only where useful and within the existing turn budget. |

Use the existing provider abstraction. Verify the installed AI SDK version and select its compatible Google provider adapter. Preserve the Groq integration for fallback and rollback. Configure primary and fallback providers independently. Keep keys server-side. Validate actual model access with a neutral smoke request. If Gemini is unavailable, report degraded operation clearly and continue independent work. A Groq response does not count as a Gemini test.

**Fallback boundary.** Allow one Groq attempt after a Gemini timeout, rate limit or temporary server failure, within the existing turn deadline and two-generation ceiling. Disable hidden retries. Fallback is available only before a side effect. Never send a successful Gemini interpretation to Groq for translation or confirmation. If a proposal is ambiguous, conflicts with critical facts or is invalid, clarify or return a safe error. Do not ask another model to overrule the guard. After an uncertain write, reconcile the saved turn and receipt. Never replay a write through fallback.

**Privacy.** Use synthetic examples for testing. Google’s unpaid Gemini terms prohibit sending sensitive, confidential or personal information. Extract and retain personal restrictions server-side, redact or replace sensitive spans with neutral placeholders and restore their meaning only inside the controller. Sanitize prior context as well as the latest turn. If a request cannot be safely minimized, use a local safe path or ask a focused question. Never transmit addresses, identity data, raw allergy profiles, private recommendation metadata, credentials, approval challenges or full order history. Apply the same minimization before fallback. Do not log raw prompts, transcripts or audio.

### How Genie decides what to do

1. Load the authenticated owner, thread state, current visible choices, active cart version, constraints, cautions and pending decisions. Process protected approval and cancellation flows before ordinary language routing.
2. Use local handling for trusted UI selections and a small set of whole-message commands. A command must have exactly one interpretation and an unambiguous current target. Normalizing case, whitespace and punctuation is fine. Never drop negation, numbers, conditions or unmatched words.
3. If the target is genuinely missing, ask one question. If the wording is complex, let Gemini interpret the complete sanitized request. Do not act on the first recognized substring. Avoid a large Hindi regex library or an arbitrary model-confidence threshold.
4. Ask for a typed proposal in the existing schema covering action, language, target reference, quantity and operation, constraints, preferences, conditions and ambiguities. Extend the internal schema only where needed. Resolve IDs from owner-visible state. Models cannot invent IDs, approve orders, authorize budget raises or modify saved restrictions.
5. Independently check quantity versus ordinal, increment versus set, negation scope, allergens, price, time, diet and conditional instructions against the original message. If critical facts disagree or remain unclear, ask one focused question and leave the cart unchanged.
6. Apply the same basket and checkout policy as English. Check a conditional maximum against the projected total under the existing versioned mutation guard. A one-off condition does not silently raise, clear or replace a saved budget. Keep at most one atomic cart write per turn and the existing six-tool bound.
7. After a verified result, render a short reply with actual quantities, prices, status and constraints. Persist structured state and localized text. Preserve English and `hi-Latn` per thread. Short follow-ups like “second one” retain the established language. A clear language switch or explicit request updates it. Never infer language from a dish name alone.

### Minimum regression examples

Use these as focused development checks now. The broader model-quality evaluation belongs to P09.

| Input and context | Expected result |
|---|---|
| “Cart dikhao” | Read the current cart. No mutation or model call needed. |
| “Do kar do” with one focused item | Set quantity to two. Without a clear target, ask which item. |
| “Do aur add karo” with quantity two | Increase to four, subject to the projected basket checks. |
| “Do number wala add karo” | Add one unit of visible option two. |
| “Do mat karna” / “Do nahi, teen kar do” | The first never sets two. The second sets three only with a clear target and verified correction. |
| “Do kar do agar 500 ke andar hai” with one ₹272 dosa | Two would cost ₹544. Preserve one and the previous budget. Explain the condition failed. |
| “₹300 se kam” / “₹300 tak” | Maximum ₹299 / ₹300 respectively, in whole rupees. |
| “Bina moongfali” / “Nuts se allergy hai” | Exclude peanuts / clarify peanuts, tree nuts or both. Never clear an existing restriction. |
| “Aaj dosa nahi, kuch naya” | Exclude the dosa family for this request and preserve long-term history. |
| “Nashta dikhao” at 17:00 | Send `prefer.meal` as breakfast once. Do not score the snack clock as well. |
| “Show me something milder” after Hinglish browsing | Resolve the current anchor, use the same ranking and guardrails, and honour a clear language switch. |
| “Haan, lekin quantity badal do” | Handle the edit or clarify the quantity. No approval. |
| Model outage with conditional text | Preserve the full condition. Ask for clarification or offer manual controls. Never execute a partial match. |

**Replies.** Render English or Roman-script Hinglish using the same verified facts. For example, “Do dosas ka total ₹544 hoga. Aapki limit ₹500 hai, isliye cart mein abhi bhi ek dosa hai.” Give an English allergy warning with a clear Hinglish explanation when appropriate. Keep the authoritative checkout summary, amounts, simulated-order label and approval controls in English. Preserve existing standalone typed `yes` rules for genuinely typed turns with a valid active challenge. Never infer approval from casual agreement.

**Exit check.** Show one English and one Hinglish journey through the real workflow, a forced transient fallback, a missing-target clarification and a blocked conditional edit. Verify the P07.6 ranking and MCP isolation tests still pass. Record provider and model IDs, aggregate latency and outcomes without private content. No head-to-head benchmark.

## 2. P07.8 — Live tracking in chat

**Customer experience.** Once placement is confirmed, update a single receipt card keyed by order ID. Reuse the component in chat and the order detail page. Keep the quoted delivery estimate distinct from the accelerated simulation. Show the current step, last verified update, Refresh and an eligible Cancel action. Do not insert a new assistant message for each status or invent map or driver data.

| Elapsed time from placement | Server status | Cancellation |
|---|---|---|
| 0 to under 15 seconds | PLACED | Allowed after confirmation |
| 15 to under 45 seconds | ACCEPTED | Allowed after confirmation |
| 45 to under 90 seconds | PREPARING | Too late |
| 90 to under 150 seconds | OUT_FOR_DELIVERY | Too late |
| 150 seconds onward | DELIVERED | Terminal |
| Successful early cancellation | CANCELLED | Terminal, no further progression |

### Implementation sequence

1. Reuse the existing status simulator and database time. Implement the planned session-authenticated A10 endpoint at `GET /api/orders/:id/events` behind `ENABLE_TRACKING_STREAM`. Use a separate bounded SSE stream for tracking. The normal chat stream can finish as soon as the turn is complete.
2. Start with an owner-verified MCP `track_order` read. Issue a fresh scoped credential on reconnect. Reject inaccessible orders uniformly. Never trust an order ID, owner, last event ID or status supplied by the browser as proof of access.
3. Send an initial authoritative snapshot, then changes only. Use the order ID and state for deduplication. Retain the A10 fields for order ID, status and cancellability. Derive the countdown from server placement time and a server clock reference, using the existing receipt or minimal authenticated timing data. A timer can disable a control but cannot authorize cancellation or advance order state.
4. While cancellation is possible, recheck through MCP every five seconds and at transition boundaries. This catches cancellations made through another client. After 45 seconds, recheck at the next scheduled transition, stream restart or manual refresh. Keep heartbeats every 15 seconds and close each stream within 45 seconds, with a 60-second route budget. Avoid duplicate reads when timers coincide. Never hold an open database transaction while waiting.
5. Reconnect while the card is visible and active. Respect the last event ID, fetch current state immediately and ignore older or duplicate updates. Use bounded backoff on transient failure. On disconnect retain the last verified status, mark it stale and keep manual Refresh. Clear subscriptions on hidden tab, route change, logout or terminal state. Revalidate on return. A revoked or expired session ends access.
6. Use the existing confirmed `cancel_order` path. The server rechecks eligibility after acquiring the order lock. If preparation begins during confirmation, show the latest status and explain that cancellation closed. A late event cannot undo a terminal state.
7. Keep manual tracking when the flag is off. Reuse existing order history for personal MCP orders opened on the site. Background updates must never trigger Gemini, Groq, speech playback or another placement.

**Exit checks**

- Test 0, 14, 15, 44, 45, 89, 90, 149 and 150 seconds with a controlled clock. Verify the real SSE connection delivers updates without customer messages.
- Cancel through another client at 20 seconds. The visible card should catch up on the next successful check, normally within five seconds plus transport delay. Test a cancellation racing the 45-second boundary.
- Verify reload during preparation, reconnect after delivery, duplicate event replay, two orders on one account, foreign ID rejection, logout, hidden-tab resume and manual refresh with streaming disabled.
- Confirm one card per order, one accessible announcement per transition and no ongoing requests after terminal status. Label simulated timing clearly.

## 3. P07.9 — Voice input and output

**Flow.** A deliberate mic tap starts recording. Stop sends audio for transcription. The returned text is an editable draft. Only an explicit Send submits that draft to Genie. After the normal text reply appears, optional playback can read a short summary. The audio upload and the chat submission are separate actions.

| Part | Selected approach |
|---|---|
| Browser capture | Microphone permission and MediaRecorder, visible listening state, Stop and Discard, 20-second maximum |
| Speech to text | Authenticated `POST /api/voice/transcribe` forwarding a short clip to Sarvam Saaras V4, `saaras:v4`, automatic language detection and `translit` for Roman text |
| Understanding | The same English/Hinglish workflow from P07.7, with voice provenance retained |
| Text to speech | Authenticated `POST /api/voice/speak` using Sarvam Bulbul V4 Flash, `bulbul:v4-flash`, a tested English or mixed English-Hindi voice |
| Recovery | Typing remains available. Offer browser speech when supported and explicitly chosen. Preserve text when audio fails. |

### Input and checkout protection

- Keep `ENABLE_VOICE` independent. Use HTTPS, request microphone access only after a tap and explain that transcription sends audio to Sarvam. Discard releases microphone tracks and clears temporary audio. Stop playback before recording. Keep a typed draft safe if permission is denied or transcription fails.
- Use a browser-supported recording format accepted by the speech provider. Post multipart audio. Validate session, origin, format, actual duration and bytes server-side. Start with a 2 MB clip limit. Reject excessive clips gracefully. Keep audio in transient memory and out of application storage, logs, traces and model prompts. Do not promise that an external provider retains nothing.
- Show transcription progress, then place the result in the focused composer. Never auto-send. Ignore late results after discard, navigation or logout. Never silently overwrite edits made while transcription was pending. Empty or uncertain text prompts a retry or typing.
- Give voice a server-recognised submission path. Bind a short-lived draft reference to owner, session and thread. Preserve voice provenance through edits, retries and browser recognition fallback. Do not rely solely on a client-supplied boolean. Send only the final edited text through the shared turn controller.
- Keep the speech and voice-submit paths outside checkout approval. Never attach a checkout challenge to a voice draft. Reject approval fields on that path server-side. Starting voice input must clear or invalidate any pending typed-approval handoff for that interaction. A transcript saying “yes”, “haan” or “confirm”, even after editing and pressing Send, creates **zero approvals**. For this interaction require the visible amount-labelled button, with a second distinct action above ₹2,000. Preserve ordinary typed checkout in the separate typed flow.
- Retain the same idempotency key for a retried Send. No transcript may change the profile, bypass a restriction or repeat a committed cart edit. Treat ambiguous quantities and missing negations conservatively. Let the customer correct the draft.

### Output and provider failure

- Default automatic playback to off. Provide a labelled Listen/Stop action for supported assistant replies and optionally a per-session auto-play switch. Never reintroduce the message-copy icon. Display the text response first. Load speech controls and request audio only when needed.
- The speech endpoint accepts an owned completed turn reference. Build a bounded summary from verified facts on the server. Do not expose a general text-to-speech proxy. For English, speak a compact English summary. For Hinglish, use Devanagari for Hindi words where it improves pronunciation and retain English words as appropriate. Derive display and speech from one set of facts without a translation model.
- Example display — “Cart mein 2 Masala Dosa hain. Total ₹544.” Example speech — “Cart में दो Masala Dosa हैं। कुल पाँच सौ चवालीस रुपये।” Verify spoken quantities, currency and negation. Do not read addresses, personal details, tokens, raw tools, private recommendation evidence or the full review aloud.
- Stop old audio on a new recording, a new playback request, navigation or logout. Release temporary object URLs. If autoplay is blocked, let the customer tap Listen. Never auto-read historical replies on reload.
- Keep Sarvam keys server-side. Rate-limit both routes per authenticated owner and enforce a shared usage cap. Handle quota exhaustion, throttling, timeout, silence, unsupported codecs and network loss without repeating an order. No automatic paid top-up. Offer browser recognition as a separate retry if supported. Do not silently forward an existing recording to another provider.

**Exit checks**

| Test | Required result |
|---|---|
| English and Hinglish speech | A real clip in each language reaches the editable composer. No chat turn exists before Send. |
| “Do dosa mangwa do, moongfali nahi” | Preserve quantity two and peanut exclusion through selection. Recheck the actual basket. Show a review only through the existing workflow. |
| Misheard ₹300 as ₹3,000 | Customer corrects the draft. Only the corrected amount is processed. |
| Spoken approval, edited transcript, repeated Send and injected approval fields | No approval or placement through voice. Confirm both stages of a high-value review using distinct visible actions. |
| Denied mic, timeout, exhausted credits and unsupported browser | Text chat and cart remain usable. No retry loop, duplicate edit or lost draft. |
| Playback and privacy | Text appears without waiting for TTS. Stop works. Audio contains only approved summary facts. A foreign turn ID cannot generate speech. |
| Voice disabled | Existing typed paths work without speech calls, permission prompts or audio downloads. |

## 4. Final handoff and evaluation boundary

Run the current lint, type check, production build, seeded integration tests and relevant browser journeys. Keep real HTTP MCP checks for discovery, cart updates, approval, cancellation and tracking. Recheck cross-owner denial, single-write recovery, stale cart handling and personalized results. Run one integrated path from an editable Hinglish voice draft through selection, explicit checkout and a live receipt.

**Before stopping, report** the files changed, provider configuration names without secret values, feature switches, results by phase, regressions, workarounds, latency observations and anything still unverified. Separate real provider tests from fixtures. If credentials or microphone access are unavailable, finish independent checks and identify the specific live checks still pending. Update the progress log. Stop before documentation synchronization or final UI work.

**P09 only.** Evaluate the same Gemini primary model on English and Roman Hinglish. Keep the organizer’s original intents unchanged and report extra Hinglish cases separately. Record actual model and fallback status per turn. Separate deterministic, Gemini, Groq fallback and failed turns. Count failures in end-to-end metrics. Assess targets, quantities, negation, allergens, budget, clarification, task success, unsafe actions, tool calls, latency and cost. Preserve first-run results before revising prompts and rerunning failed cases. No separate model competition or translation benchmark is planned.

### Provider references

- [Gemini 3.5 Flash-Lite capabilities](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) · [Gemini API terms and unpaid data handling](https://ai.google.dev/gemini-api/terms)
- [Sarvam Saaras modes and audio formats](https://docs.sarvam.ai/api/api-guides-tutorials/models/saaras) · [Bulbul mixed-language speech](https://docs.sarvam.ai/api/api-guides-tutorials/models/bulbul)
- [Sarvam pricing and quota responses](https://docs.sarvam.ai/api/getting-started/pricing) · [Vercel function limits](https://vercel.com/docs/functions/limitations)
