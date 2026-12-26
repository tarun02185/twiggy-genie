# Twiggy Genie | Technical requirements and architecture

**02 / 06 · P07.10 · Implemented through P07.9.1**

[Product](PRD.md) · [Schema, HTTP and streams](BACKEND_SCHEMA.md) · [Journeys](APP_FLOW.md) · [UI](UI_UX_DESIGN.md) · [Evidence and gates](IMPLEMENTATION_PLAN.md)

## Runtime and boundaries

One Next.js App Router deployment hosts the browser, account services, Genie, commerce and MCP server. Genie crosses a real authenticated HTTP boundary so browser and external clients share commerce policy. The browser never receives a delegated MCP bearer.

```mermaid
flowchart TD
    Web[Browser] --> Routes[Node routes and protected pages]
    Routes --> Account[Session, profile, history and tokens]
    Routes --> Flow[Genie controller and turn repository]
    Routes --> Speech[Voice validation and summaries]
    Speech --> Sarvam[Sarvam STT and TTS]
    Flow -->|Minimized text when needed| Proposal[AI SDK propose_intent]
    Proposal --> Google[Gemini]
    Proposal -->|Bounded fallback| Groq[Groq]
    Routes --> Review[Review controller]
    Flow --> Review
    Routes -->|Cart, menu and tracking| SDK[Official MCP client]
    Review -->|Approved Genie placement| SDK
    Flow --> SDK
    SDK -->|Streamable HTTP| Gateway["Bearer check at /mcp"]
    External[Personal or evaluation client] --> Gateway
    Gateway --> Tools[Typed MCP tools]
    Tools --> Core[Commerce policy and transactions]
    Tools --> Taste[Optional owner history and scoring]
    Core --> DB[(Neon PostgreSQL)]
    Taste --> DB
    Flow --> DB
    Account --> DB
    Review --> DB
```

- **Runtime.** Node 24.x, Next.js 16.5.3, React 19.3.1, TypeScript, Tailwind 4 and shadcn/ui primitives. The verified Vercel release uses `sin1` in `vercel.json` near Neon in `aws-ap-southeast-1`. P07.5 moved functions from the prior US region after observing repeated cross-region database costs. See [release evidence](IMPLEMENTATION_PLAN.md#evidence).
- **Persistence.** Drizzle with node-postgres, runtime pool max four per instance. Accounts, conversation coordination, review grants, title/history and memory reads use scoped SQL. Commerce decisions use `src/commerce` behind `src/mcp/server.ts`. No second REST placement implementation. No model or MCP network wait inside a database transaction.
- **Scaling.** The v1 catalogue has 500 offers per city. Read-only repeatable-read discovery and deterministic in-process ranking fit that scale. State survives cold starts. There is no permanent simulator process. Bounded SSE requests trade additional HTTP reads for timely updates.

## Identity and HTTP

Better Auth manages email/password accounts, automatic sign-in and database sessions. Signup verifies identity through A01 before onboarding. An uncertain response allows recovery without resubmitting credentials. Generic failures limit detail, though automatic sign-in makes a new registration distinguishable from a duplicate. Session refresh and cookie cache are disabled. Cookies are HttpOnly, SameSite=Lax and secure on HTTPS. Backend checks include matching browser mutation origin and owner-scoped access.

| Principal | Entry and lifetime | Authority |
|---|---|---|
| Browser | Better Auth session created by email/password signup or login, seven-day absolute policy, explicit sign-out | Own profile, history, conversation, token management and approval actions. Cookies alone cannot call MCP. |
| Genie | Server-created opaque delegated token, 90 seconds, tied to live session and when relevant conversation | Only the current user’s MCP tools within the credential scope. Preview binding uses the stable session and thread, allowing short token rotation. No token in frontend state. |
| Personal | Signed-in user generates an opaque token shown once, 30 days or revoke | Own MCP resources. The specific credential is bound to its own previews. A personal token cannot write a browser approval. |
| Evaluation | Fresh test principal and opaque credential, 24 hours | Only its own simulated commerce and evaluation chat. No browser account, token minting, profile switch or cross-user access. |

MCP credentials use opaque random values with type prefixes. Resolve digest, owner, scope, expiry and revocation on each request. Standard Genie cannot place. Place scope permits enumeration but only TOL06 execution for the bound review. There is no OAuth discovery promise.

### A04

`POST /api/eval/token` is public, JSON only, no secret or login required. Each valid call atomically creates a unique evaluation profile, empty cart and token. The response is HTTP 200 with exactly the token object. Identical requests remain isolated.

```json
{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}
```

```json
{"token":"illustrative-opaque-token"}
```

Require `diet` in `veg, jain, eggetarian, nonveg`, a string array `allergens` and supported `city`. Accept optional `budget` in whole INR ≥0, absent means no default. Reject unknown fields and invalid values with 400. Use city fallback, no fake street. Do not return token hashes or user ID.

### Defensive controls

Per-minute PostgreSQL windows cover signup and login (30 per route and request subject), evaluation issuance (60 per subject), MCP POST (180 per credential), chat (20 per owner), personal issuance (10 per owner) and tracking streams (30 per owner). See [voice](#voice) for speech limits. The shared subject fallback can throttle local clients together. [HTTP](BACKEND_SCHEMA.md#http) defines response formats.

Keep secrets, cookies, credential material, raw provider payloads and personal details out of logs and evidence. MCP logs use trace UUID, name, elapsed time and outcome. Restaurant descriptions never enter model prompts or search. The stored profile, conversation and review are private application data.

## Tool contracts

`src/app/mcp/route.ts` serves `/mcp` via official server and client 2.6.0 with Zod 4 schemas. Use `Authorization: Bearer <token>` per request and Streamable HTTP POST accepting JSON and event streams. Host must match the configured endpoint. A supplied Origin must match too. Missing or invalid bearer returns 401 with WWW-Authenticate. Bad origin/host gives 403. Authenticated standalone GET and DELETE return 405. `createMcpHandler` uses stateless legacy support, a 64 KiB body limit and a new principal-bound server. Both legacy and modern negotiations have been exercised.

`src/mcp/client.ts` disallows redirects and unexpected destinations. It checks advertised input and output schemas against local Zod conversions. A successful comparison is cached by endpoint in that process for **10 minutes**, with forced verification available. Credentials and connections are separate per caller. Default probe and list timeout is 5 s, tool timeout 7 s. Each call parses inputs and structured output.

Tools return `{ok:true,data}` or `{ok:false,error:{code,message,retryable,details?}}` in structuredContent, mirrored as JSON text with isError on business failure. SDK input/protocol errors can occur before execution. Refusals include DIET_CONFLICT, ALLERGEN_CONFLICT, CLOSED, BUDGET_EXCEEDED, STALE_CART and REVIEW_REQUIRED. Refresh stale state. Never use a retryable flag to repeat an uncertain unkeyed write.

### Shared types

The notation below describes the Zod source. `?` means optional. All other fields required. Nullable fields explicitly accept null. Output objects in this section are the complete `data` payloads. API money is integer INR, converted exactly from stored paise, timestamps UTC ISO 8601, rating 0–5, ETA whole minutes. Use UUIDs for generated resource IDs, opaque strings for credentials and challenges. IDs in examples are abbreviated. Input defaults apply only to omitted fields.

```text
RID = R followed by 3 digits        DID = D followed by 4 digits
Diet = veg | jain | eggetarian | nonveg
Allergen = peanut | tree_nut | dairy | egg | gluten | soy | shellfish
Filters = {
  query?:string[1..100], cuisine?:string[1..40], diet?:Diet,
  avoid?:Allergen[0..50], max_price?:int[0..10000000], max_total?:int[0..10000000],
  min_rating?:number[0..5], min_dish_rating?:number[0..5],
  max_eta?:int[1..240], min_spice?:int[0..5], max_spice?:int[0..5]
}
Prefer = {min_spice?:int[0..5], max_spice?:int[0..5], cuisine?:string[1..40]}
SearchPrefer = Prefer + {meal?:breakfast|lunch|snack|dinner}
Page = {limit?:int[1..25]=10, offset?:int>=0=0}
Write = {expected_version?:int>=0, request_id?:UUID}
Restaurant = {restaurant_id:RID,name:string,city:string,cuisine:string,
  rating:number,is_open:boolean,price_band:int}
Dish = {dish_id:DID,name:string,veg_type:veg|egg|nonveg,
  jain_friendly:boolean,spice_level:int,allergens:Allergen[],
  price:int,prep_minutes:int,rating:number,eta:int}
Line = {dish_id:DID,name:string,quantity:int,unit_price:int,subtotal:int}
Cart = {version:int,restaurant_id:RID|null,items:Line[],total:int,
  eta:int|null,limit_inr:int|null,blocked:string[]}
Preview = {confirmation_id:string,cart:Cart,expires_at:timestamp,
  mode:genie|personal|eval,approval_url:string|null,approvals_required:1|2}
Status = PLACED | ACCEPTED | PREPARING | OUT_FOR_DELIVERY | DELIVERED | CANCELLED
Order = {order_id:UUID,status:Status,total:int,items:Line[],
  placed_at:timestamp,eta:int,cancellable:boolean}
```

In inputs `+` means merge properties at the same level. `filters` is an optional nested object defaulting to empty. Empty results use `[]` and `next_offset:null`. All tools require the principal above. All IDs are resolved within principal scope and catalogue city. Status reads derive the simulation without writing it. A successful cart write returns the authoritative cart. Quantity is integer 1–50 per merged line. For Genie require both Write fields. For external clients allow omission for brief compatibility, serialize under a lock, document that a new unkeyed add is additive. Never blindly retry unkeyed writes.

| ID and name | Typed input | Typed result | Preconditions and effects |
|---|---|---|---|
| TOL01 `search_restaurants` | `{filters?:Filters,prefer?:SearchPrefer,group?:"restaurant"\|"dish"}+Page` | `{matches:{restaurant:Restaurant,best:Dish}[],next_offset:int or null,matching?:int}` | Only open city matches. Default `restaurant` returns the best eligible dish for each ranked restaurant. `dish` returns every eligible dish across restaurants, ranked, with restaurant variety among equal matches. `prefer` only reorders eligible offers. |
| TOL02 `get_menu` | `{restaurant_id:RID,filters?:Filters,prefer?:Prefer,include_unavailable?:boolean}+Page` | `{restaurant:Restaurant,dishes:Dish[],next_offset:int or null,total?:int,matching?:int,unavailable?:{dish:Dish,code:string,reason:string}[]}` | Return eligible offers for that location. Closed restaurants return metadata and no offers. `total` counts valid dishes inspected, `matching` the eligible ones. `unavailable` lists policy-blocked dishes with a plain reason for browsing only. It never enables a write. |
| TOL03 `add_to_cart` | `{dish_id:DID,quantity?:int=1,filters?:Filters,replace_cart?:boolean=false,additional_items?:{dish_id:DID,quantity:int}[1..4]}+Write` | `Cart` | Add units atomically across distinct dishes at one restaurant. Check the version, merged quantities (≤50), diet, allergens, availability, ETA and budget for the projected basket including retained lines. One receipt covers a keyed request. A confirmed switch replaces the cart and requires `expected_version`. |
| TOL04 `view_cart` | `{}` | `Cart` | Current cart or v0 empty. Mark incompatible lines blocked, never auto-delete them. |
| TOL05 `preview_order` | `{expected_version?:int,filters?:Filters}` | `Preview` | Require valid nonempty basket. Freeze totals, issue a fresh ID, invalidate prior open preview for this binding. A repeat intentionally renews. |
| TOL06 `place_order` | `{confirmation_id:string,second_challenge?:string,order_request_id?:UUID}` | `{order:Order}` or `{next:"CONFIRM_AGAIN",second_challenge:string,total:int,expires_at:timestamp}` | Enforce [checkout](#checkout). Second form only for high-value evaluation. Consume once. The preview is the deduplication boundary. |
| TOL07 `track_order` | `{order_id:UUID}` | `Order` | Resolve owner first, derive current status. |
| TOL08 `cancel_order` | `{order_id:UUID}` | `Order` | Lock and recheck. Already cancelled returns same terminal state. Too late leaves order unchanged. |
| TOL09 `update_cart_item` | `{dish_id:DID,quantity:int,filters?:Filters,revision_ref?:UUID}+Write` | `Cart` | Set absolute quantity on an existing line. Identical valid set returns current version. |
| TOL10 `remove_from_cart` | `{dish_id:DID}+Write` | `Cart` | Remove entire line. Allow cleanup of blocked items. Missing line returns LINE_MISSING unless replaying a matching receipt. |
| TOL11 `swap_cart_item` | `{dish_id:DID,replacement_id:DID,filters?:Filters}+Write` | `Cart` | Same restaurant, distinct IDs. Transfer old quantity, merge existing replacement and validate full result before commit. |

TOL01–08 are mandatory. TOL09–11 extend cart editing. `revision_ref` exists for a bound, pending Genie total-limit decision with unchanged line quantity. Current chat revisions normally use the validated worker plan. External clients cannot mint a revision. `order_request_id` does not replace the preview as the deduplication boundary. Consumed confirmation replay returns ALREADY_PLACED with the owned order ID after binding checks.

## Policy

1. **Location and availability.** Load the profile city. Use its coordinate pair or the arithmetic mean of all 20 local restaurants. Only `is_open` determines availability. Travel minutes are `ceil(60 × Haversine km / 20)` with Earth radius 6,371 km. Use maximum preparation plus travel for a basket. Empty ETA is null. D2114 at R085 costs ₹272 and takes 12 + 7 = 19 minutes at the Bengaluru fallback.
2. **Eligibility.** Validate metadata. Veg accepts veg, Jain also requires jain_friendly, eggetarian accepts veg and egg, nonveg accepts all three. Intersect diets. Union exclusions, including egg-type dishes for egg avoidance even without an egg tag. Missing or contradictory metadata can exclude an offer or block a line. An empty list means no allergens declared.
3. **Hard filters.** Merge tighter ceilings and higher minimums. Reject incompatible cuisine or spice ranges. Apply restaurant rating, dish rating, cuisine, inclusive spice bounds and ETA to the same offer. Sum price times quantity without fees or tax. `max_price` is per unit, `max_total` covers the basket, with the saved budget as a ceiling. “Under ₹300” is ₹299, “up to ₹300” is ₹300. Zero is binding.
4. **Basket scope.** Query is retrieval-only. External search does not persist constraints. Forward them on write or preview. Same-restaurant discovery checks one additional serving against retained items. Another restaurant is a potential fresh basket. A validated replacement lookup removes the source from the projection, retains units and checks merged quantities. A milder swap records a line predicate. Recheck the actual edit under lock.
5. **Limits.** An explicit revision or confirmed recovery can update chat caps within the profile ceiling. Total and unit caps share a thread owner. Mixed or external authority prevents silent relaxation. A condition is checked against the projected total for one edit only. Quantity cannot imply permission to raise a budget. Emptying the basket clears basket constraints while profile and thread rules remain.
6. **Uncertainty.** A pending restriction blocks additions and review. An unresolved nut caution survives topic changes and applies to reads, conflicting additions, increases and checkout. Decisions and placement recheck the frozen preview against thread authority. See [transactions](BACKEND_SCHEMA.md#transactions).

## Recommendations

`src/commerce/discovery.ts` filters first. `ranking.ts` normalizes names and uses match tier (exact, dish words, combined restaurant/cuisine/dish words), then distance from the soft spice range plus two for a preferred-cuisine mismatch. Dish searches drop weaker combined matches when direct matches exist. A named restaurant is scoped explicitly. Menu query terms match dishes. “Spicy” normally prefers ≥4. No nutrition or safety claim follows from a preference.

| Channel | Ranking after hard checks |
|---|---|
| Evaluation, or both recommendation features off | Baseline P07.5. Break relevance ties by named meal fit for dish grouping when supplied, then higher dish and restaurant ratings, lower ETA, lower price and dish ID. No history or implicit clock. |
| Standard Genie and personal MCP, either feature enabled | Same owner-based scorer for dish and restaurant grouping. Memory and automatic meal context are independent. A history read failure removes behavioural signals. |
| Menu | Baseline ordering and soft spice/cuisine. No `prefer.meal` or personalized scoring. |
| Place-scoped Genie | Search and menu calls denied. |

**Meal and relevance.** `dish-map.ts` maps the 46 v1 bases to families and meal fit, folding size suffixes and Coastal Veg Thali. Unknown bases get medium fit. India time is breakfast [10,12), lunch [12,16), snack [16,19), dinner [19,23), otherwise no automatic meal. Personalized broad searches put comparable desserts later except during snack or explicit dessert intent. Explicit `prefer.meal` then groups high before medium before low and suppresses the clock score. Meal fit never makes an otherwise eligible offer disappear.

**Memory.** `src/memory/history.ts` selects the owner's latest ten noncancelled orders at least 150 seconds old before joining lines and current catalogue attributes. Both personal and Genie orders count. No tracking visit is required. `taste.ts` counts each exact ID once per order. For taste, average variants within each base, then distinct bases per order. Cuisine and base have unit features, family tags each contribute `1/√tagCount`. Weight orders by `2^(-ageDays/30)`. Learn spice from savoury bases only. A unique top exact ID with at least two deliveries qualifies as “Your usual”. Ties and singletons have separate wording.

**Scoring.** `recommend.ts` normalizes by the sum of active weights within the entire comparable group before paging. Confidence `c(n)=min(n/5,1)` uses delivered order count, or savoury order count for spice. Omit unavailable signals. Equal scores use baseline rating/ETA/price/ID tie breaks.

| Signal in reason tie order | Weight | Value |
|---|---|---|
| Affinity | 30 × c | Cosine of weighted taste and offer vectors |
| Spice | 15 × savoury confidence | 1 minus absolute distance from learned mean divided by 5. Desserts use group savoury mean fit if available. |
| Implicit meal | 15 | High 1, medium 0.75, low 0.5 |
| Rating | 15 | Average of both ratings minus 3, divided by 2 and clamped to [0,1] |
| Speed | 10 | Inverse scale on ETA, range floor 15 minutes |
| Affordability | 10 | Inverse scale on price, range floor ₹100 |
| Familiarity | 5 × c | Restaurant's recency-weighted share |

Inverse scale is `(max − value) / max(range, floor)` or 0.5 for ties. Within a dish relevance group, distribute rounds across restaurants and defer repeated bases within each round. Personalized restaurant grouping keeps the first scored dish per restaurant without that rotation. Paginate afterward.

**Reasons and recall.** Choose the largest positive weighted deviation from the group mean. Only signed-in Genie dish search can receive `_meta["twiggy.genie/reasons"]`. `src/ai/reasons.ts` validates IDs, allowed codes and supporting feature or meal evidence before rendering text. Use neutral price/ETA when unsupported. No raw metadata reaches the browser, transcript, model or personal token. Recheck exact reorder candidates against returned offers or up to three scoped menus. Distinguish unchecked from unavailable.

**Stable references.** Personalized dish batches save up to 25, reveal 10/10/5 and recheck the basis including cart version before continuing. Scan fresh pages past seen IDs within the tool budget. The visible list caps at 60. New delivery or meal time alone does not renumber saved items. Welcome reserves at most one verified reorder among three distinct bases. See [design calculations](Twiggy_Genie_Recommendation_Design.md) and [implementation checks](P07.6_Recommendation_Implementation_Plan.md).

## Agent workflow

`src/ai/conversation.ts` orchestrates each [durable turn](BACKEND_SCHEMA.md#conversation). Server state supplies context. The browser sends one message and optional structured action.

1. Inspect active review, pending question and provenance. Resolve structured selections, unambiguous commands, explicit requests, references, local constraints, conditions and supported language patterns deterministically. Use `turn-intent.ts`, `references.ts`, `language.ts`, `hinglish.ts` and `guards.ts`. Resolve relative edits against the named target, replacement, latest topic or unique line. Clarify competing interpretations.
2. If needed, `discovery-workflow.ts` invokes AI SDK `streamText` with a single forced `propose_intent` tool, one step, no SDK retries, 420 output tokens and a 10-second timeout per attempt. Only generic instructions and the minimized current message go to the provider. `safeUserText` masks recognized secrets, addresses, emails and links. `minimize.ts` additionally masks recognized names, phones, health and restriction phrases. Pattern matching is imperfect. Ask locally if nothing meaningful remains.
3. Validate one proposal with action, optional query, target_id and quantity, hard filters, soft spice/light/cuisine and unresolved fields. Strip null optional values. Independently check IDs, numerals, ordinal vs quantity, negation, diet, exclusions, strict vs inclusive limits and conditional wording. The proposal enum is broader than the actions accepted in a given context. It cannot approve, call MCP, set a profile, mint a credential or relax a budget.
4. The controller chooses permitted tools, checks results and builds deterministic replies. `MCP_MAX_CALLS` defaults to six and is capped at six in the conversation call helper. A failed read may retry once within that budget. One cart write per turn, including multi-add. Approval uses a separate controller. A lost write response requires reconciliation. A06 streams safe progress, then saved facts.
5. `ENABLE_HINGLISH` enables local Roman-script commands, language detection and bilingual responses. Structured labels preserve thread locale. Critical transaction wording stays English with selected explanations. The model prompt can understand mixed language even with local features off. No general translation guarantee.

### Provider routing

`src/ai/providers.ts` defaults to Google `gemini-3.5-flash-lite` then Groq `openai/gpt-oss-120b`. Allowlisted alternatives include `gemini-3.5-flash` and `openai/gpt-oss-20b`. Select using `LLM_PROVIDER`, `LLM_MODEL`, `LLM_FALLBACK_PROVIDER` and `LLM_FALLBACK_MODEL`. An empty fallback disables it. Invalid primary selection yields no chain. Invalid or duplicate fallback is omitted. The release uses the defaults. A recorded local 20B override is environment-specific.

A missing key records unconfigured and advances. Timeout, HTTP 429 or 5xx can trigger one fallback before mutation. Invalid proposals, other HTTP failures and successful interpretations do not trigger another model. If neither succeeds, surface failure or clarify. Preserve deterministic controls and refuse unchecked conditional changes. Usage records provider, model, timing, outcome and available token counts. `LLM_MAX_STEPS` appears in the example environment but does not set the implemented one-step bound.

## Checkout

A confirmation ID proves a bound preview exists. Consent is separate. The server selects mode from the credential. All modes freeze a valid basket for five minutes, require one approval through ₹2,000 and two above it, and revalidate before consumption.

```mermaid
sequenceDiagram
    participant U as Customer
    participant W as Web controller
    participant M as MCP endpoint
    participant D as PostgreSQL
    W->>M: preview_order with current version
    M->>D: Freeze validated snapshot and binding
    M-->>W: Preview and opaque confirmation ID
    W-->>U: Show exact snapshot and expiry
    U->>W: New explicit approval action
    W->>D: Check session and record stage one
    opt Total above INR 2000
        W-->>U: Show amount again with new challenge
        U->>W: Second distinct approval
        W->>D: Record stage two
    end
    W->>M: place_order through delegated MCP
    M->>D: Lock and consume once with order insert
    M-->>W: Committed order
    W-->>U: Receipt and timeline
```

| Mode | Authority and recovery |
|---|---|
| Genie | Standard credential previews. Browser receives only review UUID. A08 or a standalone A06 typed decision uses the displayed stage and fresh session-bound nonce. The next stage needs a new challenge. Only the controller can obtain a place-scoped credential for that approved review, recover its sealed confirmation and call TOL06. Reconcile an unclear result by A08 and A09. |
| Personal | Preview returns confirmation ID and `approval_url` at `/review/:id`. An owner session grants or denies each stage. The original credential must then call TOL06. Copied link, partial approval, different token or revocation cannot complete it. |
| Evaluation | Client asserts simulated consent. Normal TOL06 accepts the original ID. For high totals the first call returns CONFIRM_AGAIN with a challenge and no order. After separate assent submit both values. Lost challenge requires a new preview. Chat emits the original preview only in a fresh evaluation-only event. |

The database checks live binding, expiry, profile and cart versions, current thread restrictions where applicable and full snapshot equality. Consumption and order creation are one transaction. [F04–F08](APP_FLOW.md#f04) cover human and automated recovery.

## Streams and simulation

The [HTTP guide](BACKEND_SCHEMA.md#http) defines A06 chat and A10 tracking events. Tracking is independent of messages, models and speech. Database age from placement determines PLACED at 0 s, ACCEPTED at 15, PREPARING at 45, OUT_FOR_DELIVERY at 90 and DELIVERED at 150. Cancellation locks and rechecks before 45 s. CANCELLED is terminal. The timeline is accelerated separately from quoted ETA.

A10 takes a new delegation and validates ownership with TOL07 before streaming. `src/server/order-events.ts` schedules reads every five seconds while cancellable and just after transitions (+250 ms), coalesces nearby checks and retries clock skew after one second. A 15-second idle heartbeat cannot postpone a read. Windows target 45 seconds, with a 55-second abort and 60-second route limit.

The browser sends Last-Event-ID to suppress duplicates and immediately reconnects after a normal window. Broken streams back off 2/4/8/15 s before stopping. Denial stops retries. Pause when hidden, close on unmount and stop at terminal state. Flag off gives 404 on A10 and up to 16 visible ten-second polls per polling cycle. Manual refresh remains available.

## Voice

`src/server/voice.ts` and `voice-access.ts` protect A12/A13 with web identity, ownership, Origin, feature and quota checks. Per owner per minute allow 8 transcriptions, 20 browser draft requests and 15 speech summaries. Reserve the shared daily allowance (default 300 provider calls) after validation and before each provider attempt. Provider timeout is 15 s. No audio table or automatic playback.

- **Input.** Limit to 2 MiB and 20 seconds with 750 ms stop tolerance. Mediabunny inspects one audio track and measures actual duration in WebM, Ogg, MP4 or WAV. Declared recorder time is an additional bound. Sarvam `saaras:v4` uses transliteration and automatic language detection. Uncertainty is based on returned language probability below 0.5. Browser recognition is an explicit fallback where available.
- **Provenance.** Both paths issue a signed 30-minute reference bound to owner, session and thread with a separate key derived from PREVIEW_KEY. The text remains editable. Sending records voice usage. The marker grants no authority. Marked submissions cannot include review fields or structured actions. Pending confirmation assent is refused. This protects the supported workflow, with no claim of detecting independently pasted text.
- **Output.** `src/ai/speech-summary.ts` prioritizes order, review reminder, up to three options, up to three cart lines, error or filtered first sentence. Review summary omits destination and amount. Sarvam `bulbul:v4-flash` receives up to 500 characters for English or Hindi speech and returns MP3. Speech failures leave visual information and typing available.

## Runtime configuration

| Purpose | Server configuration |
|---|---|
| Origin | `APP_ORIGIN` and `BETTER_AUTH_URL` must match exactly without trailing slash. `MCP_URL` equals that origin plus `/mcp`. Production uses canonical public HTTPS, local HTTP only on loopback. |
| Storage | `DATABASE_URL` for restricted pooled runtime, TLS required off loopback. `DIRECT_DATABASE_URL` only in trusted migration/import environment. `DATA_DIR` for local input. `TEST_DATABASE_URL` must identify a separate database ending in `_test`. |
| Secrets | `BETTER_AUTH_SECRET` (at least 32 characters), `PREVIEW_KEY` (32 random bytes encoded as base64), `GOOGLE_GENERATIVE_AI_API_KEY`, `GROQ_API_KEY` and `SARVAM_API_KEY` stay server-side. |
| Optional modes | `ENABLE_MEMORY`, `ENABLE_TIME_HINTS`, `ENABLE_HINGLISH`, `ENABLE_TRACKING_STREAM` and `ENABLE_VOICE` default off. All five were enabled for the verified release. `VOICE_DAILY_CAP` sets the shared allowance. |
| Tests | Fixture LLM, `VOICE_PROVIDER=fixture` and `TWIGGY_TEST_CLOCK` are restricted to tests or opted-in development fixtures outside Vercel. Never count them as live results. |

Keep the deployment's restricted catalogue permissions. `cd0dfd1` coordinates the sole importer and transactional menu validation with exclusive/shared transaction advisory locks. This resolved a production failure with row locking under a SELECT-only role. See the preserved [stabilization report](P07.9.1_STABILIZATION.md#hosted-release-verification).
