# How Twiggy Genie handles an order

The same commerce service serves Genie, personal assistants and evaluation clients. Every channel can build a basket. The server decides which changes are valid and which principal can complete checkout.

## System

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

A Next.js application runs on Node 24 in Vercel's `sin1` region near Neon PostgreSQL. [Route handlers](src/app/api/) adapt the browser session to server operations. [Genie](src/ai/conversation.ts) and the cart, menu and review controllers use the [official MCP client](src/mcp/client.ts) over HTTP. The [server](src/mcp/server.ts) alone dispatches commerce tools to [domain code](src/commerce/). Profile management, review grants, conversation persistence and order history use owner-scoped database reads and writes.

## Data model

```mermaid
erDiagram
    USER ||--o{ SESSION : authenticates
    USER ||--o{ ACCOUNT : links
    USER o|--o| PROFILES : identifies
    PROFILES ||--o{ CREDENTIALS : issues
    PROFILES ||--|| CARTS : owns
    PROFILES ||--o{ CONVERSATIONS : owns
    CONVERSATIONS ||--o{ TURNS : records
    RESTAURANTS ||--|{ DISHES : offers
    RESTAURANTS o|--o{ CARTS : supplies
    CARTS ||--o{ CART_ITEMS : contains
    DISHES ||--o{ CART_ITEMS : references
    PROFILES ||--o{ PREVIEWS : reviews
    PREVIEWS ||--o| ORDERS : creates
    PROFILES ||--o{ ORDERS : owns
    ORDERS ||--|{ ORDER_ITEMS : freezes
    CREDENTIALS }o--o| SESSION : delegates
    CONVERSATIONS o|--o{ PREVIEWS : binds
    CONVERSATIONS o|--o{ CREDENTIALS : scopes
    PREVIEWS o|--o{ CREDENTIALS : permits
    CONVERSATIONS o|--o{ CARTS : limits
    RESTAURANTS ||--o{ ORDERS : fulfills
    DISHES ||--o{ ORDER_ITEMS : identifies
    PROFILES ||--o{ RECEIPTS : deduplicates
```

An auth user acquires a profile at onboarding. Evaluation profiles have no auth user. A profile owns one shared cart across conversations. Receipts here deduplicate cart edits. Orders and their frozen lines supply purchase receipts. Verification records and rate windows are independent. The [schema and HTTP reference](docs/BACKEND_SCHEMA.md) covers all 17 tables, constraints, payloads and transaction boundaries.

## From a message to a cart

1. [Chat](src/app/api/chat/route.ts) verifies identity, ownership, revision and client request ID. The [turn repository](src/db/repositories/conversations.ts) claims a 45-second lease and reconstructs the visible choices, active constraints and outstanding question. No database transaction waits on model or MCP traffic.
2. The controller resolves structured actions and clear commands locally. “Make it two” can apply to a unique target. With two plausible lines, Genie asks which one. A choice retains its serving count. New chats keep the account cart and its limits.
3. For open language the [interpreter](src/ai/discovery-workflow.ts) sends minimized text to a configured model with one forced `propose_intent` tool. Each attempt has a 10-second timeout, 420 output tokens and no SDK retries. A missing key, timeout, 429 or server failure can select one fallback. Pattern-based masking is imperfect. Catalogue descriptions stay outside this instruction path.
4. [Input reconciliation](src/ai/discovery-input.ts) and [guards](src/ai/guards.ts) check the proposal against customer wording, visible IDs, negation, units, amounts and conditions. A proposal grants no authority. The controller can make up to six MCP calls per normal turn, including a possible read retry, and at most one cart write. It streams tool activity and returns verified facts.
5. The gateway authenticates each request. A write locks the profile and cart, checks for a matching keyed receipt before testing the expected version and validates the entire projected basket. A material edit increments the version once and invalidates open reviews. A failed multi-add or swap keeps the original basket. An explicit restaurant switch replaces it atomically.

## Identity and HTTP

The A01–A13 identifiers below refer to [browser and evaluation routes](docs/BACKEND_SCHEMA.md#http). TOL01–TOL11 are the [MCP tools](#tool-contracts).

Better Auth manages email/password accounts, automatic sign-in and database sessions. After signup, the [account form](src/components/account/auth-form.tsx) checks that the user ID in the active session matches the ID returned by signup (authentication routes A01). This confirms automatic sign-in. It does not verify ownership of the email address. If the result is uncertain, the customer can continue through a protected route without repeating signup.

Generic failures limit detail, though automatic sign-in makes a new registration distinguishable from a duplicate. Session refresh and cookie cache are disabled. Cookies are HttpOnly, SameSite=Lax and secure on HTTPS. Backend checks include matching browser mutation origin and owner-scoped access.

| Principal | Entry and lifetime | Authority |
|---|---|---|
| Browser | Better Auth session created by email/password signup or login, seven-day absolute policy, explicit sign-out | Own profile, history, conversation, token management and approval actions. Cookies alone cannot call MCP. |
| Genie | Server-created opaque delegated token, 90 seconds, tied to live session and when relevant conversation | Only the current user’s MCP tools within the credential scope. Preview binding uses the stable session and thread, allowing short token rotation. No token in frontend state. |
| Personal | Signed-in user generates an opaque token shown once, 30 days or revoke | Own MCP resources. The specific credential is bound to its own previews. A personal token cannot write a browser approval. |
| Evaluation | Fresh test principal and opaque credential, 24 hours | Only its own simulated commerce and evaluation chat. No browser account, token minting, profile switch or cross-user access. |

MCP credentials use opaque random values with type prefixes. The server checks the digest, owner, scope, expiry and revocation on each request. A standard Genie credential cannot place an order. A placement credential can list tools but can execute only `place_order` (TOL06) for its approved review. Clients use bearer tokens directly. The endpoint does not advertise OAuth discovery.

For a working token exchange see [MCP access](README.md#mcp-access). The [profile schema](src/contracts/identity.ts) accepts four diets, a supported city, an allergen list and an optional integer budget. The [issuer](src/app/api/eval/token/route.ts) creates a distinct owner, cart and credential per valid request.

## Tool contracts

`src/app/mcp/route.ts` serves `/mcp` via official server and client 2.6.0 with Zod 4 schemas. Use `Authorization: Bearer <token>` per request and Streamable HTTP POST accepting JSON and event streams. Host must match the configured endpoint. A supplied Origin must match too. Missing or invalid bearer returns 401 with WWW-Authenticate. Bad origin/host gives 403. Authenticated standalone GET and DELETE return 405. `createMcpHandler` uses stateless legacy support, a 64 KiB body limit and a new principal-bound server. Both legacy and modern negotiations have been exercised.

`src/mcp/client.ts` disallows redirects and unexpected destinations. It checks advertised input and output schemas against local Zod conversions. A successful comparison is cached by endpoint in that process for **10 minutes**, with forced verification available. Credentials and connections are separate per caller. Default probe and list timeout is 5 s, tool timeout 7 s. Each call parses inputs and structured output.

Tools return `{ok:true,data}` or `{ok:false,error:{code,message,retryable,details?}}` in structuredContent, mirrored as JSON text with isError on business failure. SDK input/protocol errors can occur before execution. Refusals include DIET_CONFLICT, ALLERGEN_CONFLICT, CLOSED, BUDGET_EXCEEDED, STALE_CART and REVIEW_REQUIRED. Refresh stale state. Never use a retryable flag to repeat an uncertain unkeyed write.

### Shared types

The notation below describes the Zod source. `?` means optional. All other fields required. Nullable fields explicitly accept null. Output objects in this section are the complete `data` payloads. API money is integer INR, converted exactly from stored paise, timestamps UTC ISO 8601, rating 0–5, ETA whole minutes. Use UUIDs for generated commerce resource IDs, opaque strings for credentials and challenges. IDs in examples are abbreviated. Input defaults apply only to omitted fields.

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

In inputs `+` means merge properties at the same level. `filters` is an optional nested object defaulting to empty. Empty results use `[]` and `next_offset:null`. All tools require an authenticated principal.

[Catalogue lookups](src/commerce/catalogue.ts) use the current profile city to find restaurants and dishes. [Order history, tracking and cancellation](src/commerce/orders.ts) check the order owner. Changing cities leaves the customer's previous orders accessible. Status reads derive the simulated state without writing it.

A successful cart edit returns the authoritative cart. Each merged line holds 1–50 servings. Genie sends both `Write` fields, `expected_version` and `request_id`. External clients can omit them for ordinary edits. Replacing a cart requires the expected version. The server serializes edits under a lock, but repeating an add without a request ID can add the same units twice. Read the cart before retrying an uncertain edit.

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

The eight required tools (TOL01–08) cover discovery through cancellation. The three extensions (TOL09–11) edit individual cart lines. `revision_ref` exists for a bound, pending Genie total-limit decision with unchanged line quantity. Current chat revisions normally use the validated worker plan. External clients cannot mint a revision. `order_request_id` does not replace the preview as the deduplication boundary. Consumed confirmation replay returns ALREADY_PLACED with the owned order ID after binding checks.

## Policy

1. **Location and availability.** Load the profile city. Use its coordinate pair or the arithmetic mean of all 20 local restaurants. Only `is_open` determines availability. Travel minutes are `ceil(60 × Haversine km / 20)` with Earth radius 6,371 km. Use maximum preparation plus travel for a basket. Empty ETA is null. D2114 at R085 costs ₹272 and takes 12 + 7 = 19 minutes at the Bengaluru fallback.
2. **Eligibility.** Validate metadata. Veg accepts veg, Jain also requires jain_friendly, eggetarian accepts veg and egg, nonveg accepts all three. Intersect diets. Union exclusions, including egg-type dishes for egg avoidance even without an egg tag. Missing or contradictory metadata can exclude an offer or block a line. An empty list means no allergens declared.
3. **Hard filters.** Merge tighter ceilings and higher minimums. Reject incompatible cuisine or spice ranges. Apply restaurant rating, dish rating, cuisine, inclusive spice bounds and ETA to the same offer. Sum price times quantity without fees or tax. `max_price` is per unit, `max_total` covers the basket, with the saved budget as a ceiling. “Under ₹300” is ₹299, “up to ₹300” is ₹300. Zero is binding.
4. **Basket scope.** Query is retrieval-only. External search does not persist constraints. Forward them on write or preview. Same-restaurant discovery checks one additional serving against retained items. Another restaurant is a potential fresh basket. A validated replacement lookup removes the source from the projection, retains units and checks merged quantities. A milder swap records a line predicate. Recheck the actual edit under lock.
5. **Limits.** An explicit revision or confirmed recovery can update chat caps within the profile ceiling. Total and unit caps share a thread owner. Mixed or external authority prevents silent relaxation. A condition is checked against the projected total for one edit only. Quantity cannot imply permission to raise a budget. Emptying the basket clears basket constraints while profile and thread rules remain.
6. **Uncertainty.** A pending restriction blocks additions and review. An unresolved nut caution survives topic changes and applies to reads, conflicting additions, increases and checkout. Decisions and placement recheck the frozen preview against thread authority. See [transactions](docs/BACKEND_SCHEMA.md#transactions).

## Recommendations

`src/commerce/discovery.ts` filters first. `ranking.ts` normalizes names and uses match tier (exact, dish words, combined restaurant/cuisine/dish words), then distance from the soft spice range plus two for a preferred-cuisine mismatch. Dish searches drop weaker combined matches when direct matches exist. A named restaurant is scoped explicitly. Menu query terms match dishes. “Spicy” normally prefers ≥4. No nutrition or safety claim follows from a preference.

| Channel | Ranking after hard checks |
|---|---|
| Evaluation, or both recommendation features off | Break relevance ties by named meal fit for dish grouping when supplied, then higher dish and restaurant ratings, lower ETA, lower price and dish ID. No history or implicit clock. |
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

**Stable references.** Personalized dish batches save up to 25, reveal 10/10/5 and recheck the basis including cart version before continuing. Scan fresh pages past seen IDs within the tool budget. The visible list caps at 60. New delivery or meal time alone does not renumber saved items. Welcome reserves at most one verified reorder among three distinct bases. See [design calculations](docs/Twiggy_Genie_Recommendation_Design.md).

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
| Genie | A standard credential requests the preview. The browser receives the review UUID and uses it to fetch the snapshot. A review button (A08) or a typed decision in chat (A06) submits a fresh session-bound nonce for the displayed stage. The next stage needs a new challenge. Only the controller can obtain a place-scoped credential for that approved review, recover its sealed confirmation and call `place_order` (TOL06). If the response is unclear, check the review (A08) and linked order (A09). |
| Personal | Preview returns confirmation ID and `approval_url` at `/review/:id`. An owner session grants or denies each stage. The client then calls `place_order` (TOL06) with the original credential. Copied link, partial approval, different token or revocation cannot complete it. |
| Evaluation | The client asserts simulated consent. It calls `place_order` (TOL06) with the original confirmation ID. Above ₹2,000 the first call returns `CONFIRM_AGAIN` with a challenge and no order. After separate assent submit both values. Lost challenge requires a new preview. Chat emits the original preview only in a fresh evaluation-only event. |

The database checks live binding, expiry, profile and cart versions, current thread restrictions where applicable and full snapshot equality. Consumption and order creation are one transaction. The [checkout journeys](docs/APP_FLOW.md#4-review-and-place-in-genie) cover human and automated recovery.

## Streams and simulation

The [HTTP guide](docs/BACKEND_SCHEMA.md#http) defines A06 chat and A10 tracking events. Tracking is independent of messages, models and speech. Database age from placement determines PLACED at 0 s, ACCEPTED at 15, PREPARING at 45, OUT_FOR_DELIVERY at 90 and DELIVERED at 150. Cancellation locks and rechecks before 45 s. CANCELLED is terminal. The timeline is accelerated separately from quoted ETA.

The tracking stream (A10) obtains a fresh delegated credential and checks ownership with `track_order` (TOL07) before sending events. `src/server/order-events.ts` schedules reads every five seconds while cancellable and just after transitions (+250 ms), coalesces nearby checks and retries clock skew after one second. A 15-second idle heartbeat cannot postpone a read. Windows target 45 seconds, with a 55-second abort and 60-second route limit.

The browser sends Last-Event-ID to suppress duplicates and immediately reconnects after a normal window. Broken streams back off 2/4/8/15 s before stopping. Denial stops retries. Pause when hidden, close on unmount and stop at terminal state. With streaming disabled, the events route (A10) returns 404. The visible tracker polls every ten seconds, up to 16 times per cycle. Manual refresh remains available.

## Voice

[Voice processing](src/server/voice.ts) and [access controls](src/server/voice-access.ts) protect transcription (A12) and speech synthesis (A13) with web identity, ownership, Origin, feature and quota checks. Per owner per minute allow 8 transcriptions, 20 browser draft requests and 15 speech summaries. Reserve the shared daily allowance (default 300 provider calls) after validation and before each provider attempt. Provider timeout is 15 s. No audio table or automatic playback.

- **Input.** Limit to 2 MiB and 20 seconds with 750 ms stop tolerance. Mediabunny inspects one audio track and measures actual duration in WebM, Ogg, MP4 or WAV. Declared recorder time is an additional bound. Sarvam `saaras:v4` uses transliteration and automatic language detection. Uncertainty is based on returned language probability below 0.5. Browser recognition is an explicit fallback where available.
- **Provenance.** Both paths issue a signed 30-minute reference bound to owner, session and thread with a separate key derived from PREVIEW_KEY. The text remains editable. Sending records voice usage. The marker grants no authority. Marked submissions cannot include review fields or structured actions. Pending confirmation assent is refused. This protects the supported workflow, with no claim of detecting independently pasted text.
- **Output.** `src/ai/speech-summary.ts` prioritizes order, review reminder, up to three options, up to three cart lines, error or filtered first sentence. Review summary omits destination and amount. Sarvam `bulbul:v4-flash` receives up to 500 characters for English or Hindi speech and returns MP3. Speech failures leave visual information and typing available.

## Failure recovery and trade-offs

- **One commerce boundary.** The extra HTTP hop costs latency. It lets external clients and Genie exercise the same schemas, isolation and policy. Each client session is separate. A cached schema check can lag a deployment by up to ten minutes.
- **Concurrency.** The [cart](src/commerce/cart.ts) serializes edits per owner. A shared advisory lock coordinates catalogue validation with the importer. This keeps runtime catalogue privileges read-only and depends on every importer following the lock convention. Keyed retries can return an earlier result. After an uncertain unkeyed write, read the cart first.
- **Checkout.** [Review decisions](src/server/reviews.ts) and [placement](src/commerce/checkout.ts) have different authority. A nonce is single-stage and replaceable. For Genie, the recoverable confirmation is [sealed](src/server/review-secret.ts) with the owner and review as associated data. A profile change, price drift or competing edit can force another preview. If placement times out, read the review and linked order before acting. A consumed preview cannot produce another order.
- **Interrupted chat.** Reopen the thread and read the cart. Saved turns can replay by client ID. After lease expiry the server reconciles durable state. Stopping the browser stream cannot reverse a committed edit.
- **Scale and privacy.** Ranking 500 offers per city in process and recomputing taste from ten deliveries avoids a separate model or profile store. Growth would increase database and ranking costs. Recommendation quality depends on catalogue labels. Bounded tracking connections avoid a permanent simulator worker at the cost of reconnects. There is no bulk deletion schedule for historical accounts or turns.
