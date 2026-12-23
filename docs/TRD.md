# Twiggy Genie | Technical requirements

**02 / 06 · Contract owner · v1**  
[Product](PRD.md) · [Storage](BACKEND_SCHEMA.md) · [Journeys](APP_FLOW.md) · [UI](UI_UX_DESIGN.md) · [Build gates](IMPLEMENTATION_PLAN.md)

Implement this contract in `src/contracts` and import the same Zod schemas into MCP, server handlers, tests and generated client types. The fixed brief specifies the endpoint, bearer authentication, eight names, evaluation profile and response, and the preview-to-placement requirement. Other fields, error codes, supplementary tools and timings below are project choices. Preserve organizer IDs verbatim.

## Runtime and boundaries

One TypeScript repository, one Next.js App Router deployment on a Node.js runtime. Keep five internal modules with explicit dependencies. Browser sessions enter web routes. Genie’s server-side SDK client connects over real HTTP to the configured public endpoint, including during integration tests. The commerce module is a typed application API behind MCP. Its methods take an authenticated principal and validated input and never accept arbitrary owner IDs. No second set of checkout REST routes.

```mermaid
flowchart TD
    Web[Genie browser] --> Routes[Next.js web routes]
    Routes --> Flow[Workflow and checkout controller]
    Flow --> AI[AI SDK provider adapter]
    Flow --> Client[Official MCP client]
    Client --> Gateway["Bearer check at /mcp"]
    Inspector[MCP Inspector] --> Gateway
    Gateway --> Tools[Typed tool handlers]
    Tools --> Core[Commerce API and policy]
    Core --> DB[(Neon PostgreSQL)]
    Routes --> Account[Auth, profile, chat and approval records]
    Account --> DB
```

- **Web** uses React, Tailwind CSS, shadcn/ui and Motion. Server renders the protected shell. Client components own interaction and the stream. Chat, cart buttons and order actions invoke the same server-side MCP client. History and profile reads may use owner-scoped repositories.
- **Region.** Pin Vercel functions to `sin1` in `vercel.json`, next to the Neon `aws-ap-southeast-1` database. Without the pin Vercel uses its default `iad1`: build records show P01–P02 and P04–P07 functions in `iad1` and only the one-off P03 deployment in `sin1`, confirmed live by the `X-Vercel-Id` execution region. P07.5 measured 2.1–4.1 s per MCP tool call when functions ran in `iad1` (3 runs per operation from one workstation; see `progress.md` for limits). Genie's MCP client verifies tool discovery once per process and endpoint, never sharing a credential or session between callers.
- **Commerce** exposes `catalog.search/menu`, `cart.add/view/set/remove/swap`, `checkout.preview/place` and `orders.track/cancel`, in tool order below. Repositories use Drizzle with `pg` and a small pooled Neon connection. Use interactive PostgreSQL transactions for writes. No network call to Groq or MCP inside a transaction.
- **Agent** uses AI SDK Core for generation, streaming, tool selection and step bounds. A small workflow owns durable context, action permissions and consent. Groq receives sanitized inputs and bounded results. No bearer token, raw address, confirmation secret or complete catalogue goes to a model.
- **MCP** uses official v2 server and client packages, not a route that merely resembles JSON-RPC. Configure `createMcpHandler` with stateless legacy support and a fresh server context for each request. Resolve bearer credentials before handling discovery or calls. No shared mutable per-user SDK instance.
- **Simulator** derives progress from database time. A request can restart on any instance. No process timers maintain orders, sessions, quotas or conversations.

### Integration evidence and version policy

Documentation checked 22 December 2026. These are compatibility references, not successful deployment tests. Use Node 22.12+ within the 22 LTS line or a Vercel-supported later LTS satisfying all selected engines. Pin the identical Node major locally, in CI and on Vercel. Use npm exact installs and commit one lockfile. Do not mix MCP v1 imports into v2.

| Dependency | Choice and reason | Verify before freezing |
|---|---|---|
| [Next.js](https://nextjs.org/docs/app/getting-started/installation) and [Vercel](https://vercel.com/docs/frameworks/full-stack/nextjs) | Node Route Handlers, native Request/Response streaming, single origin | Confirm public production self-calls, stream flushing and no auth interstitial. [Duration](https://vercel.com/docs/functions/configuring-functions/duration) lists 300 s for Hobby with Fluid Compute. Use 30 s chat work limit and 45 s status streams with route maxDuration 60. Check [eligibility](https://vercel.com/pricing) before relying on Hobby. |
| [MCP TypeScript](https://github.com/modelcontextprotocol/typescript-sdk), [protocol modes](https://ts.sdk.modelcontextprotocol.io/v2/protocol-versions), [client](https://ts.sdk.modelcontextprotocol.io/v2/clients/connect) | Matching `@modelcontextprotocol/server` and `@modelcontextprotocol/client` 2.x, Zod 4. `legacy: 'stateless'` supports 2025 handshakes alongside 2026-07-28 traffic. | Test both modes against the same URL and run [Inspector](https://modelcontextprotocol.io/docs/tools/inspector). Pin working versions in README. |
| [AI SDK controls](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling), [Groq adapter](https://ai-sdk.dev/providers/ai-sdk-providers/groq) | Compatible stable `ai` and `@ai-sdk/groq` pair. Use `streamText`, per-step tool allowlists and a bounded `stopWhen`. | Typecheck the installed API, confirm streamed tool arguments and usage. Current docs use `isStepCount`. Wrap version differences in one adapter. |
| [Groq tools](https://console.groq.com/docs/tool-use/overview) and [quotas](https://console.groq.com/docs/rate-limits) | GPT-OSS 120B and 20B support tool calling, no parallel calls. Published free limits for each are 10 requests/min, 100/day, 8k tokens/min and 200k/day. | Account limits and response headers govern. Check both live model IDs before use. Never assume combined quotas. |
| [Better Auth](https://better-auth.com/docs/authentication/email-password), [Drizzle adapter](https://better-auth.com/docs/adapters/drizzle), [Neon pooling](https://neon.com/docs/connect/connection-pooling) | Email/password and database sessions, PostgreSQL for locks and snapshots | Match auth generator to installed runtime, inspect migration diff. Check [Neon Free](https://neon.com/pricing) quotas, including 100 CU-hours/project/month at review. No paid services enabled. |

A second hosted backend would add a deployment and auth boundary. Stateless serverless requests trade warm in-memory state for database round trips. A single small catalogue fits indexed SQL and application scoring. An unconstrained agent loop would complicate confirmation and daily quotas.

## Identity and HTTP

Configure Better Auth with `emailAndPassword.autoSignIn: true`. Registration creates the account and database session through the native transactional adapter. Forward its cookie and verify the returned identity via A01 before opening onboarding. On an uncertain result the browser offers recovery without repeating the write. Duplicate registrations and invalid logins retain generic error text and rate limits. Immediate session issuance makes a fresh registration distinguishable from a duplicate.

Accept HTTPS in deployment. Allow HTTP only on loopback in development. Return `Cache-Control: no-store` on private routes. Web requests use secure HttpOnly SameSite=Lax session cookies, server validation, same-origin checks and CSRF protection on mutations. Reject unexpected browser origins on MCP. Allow absent Origin for non-browser clients. Never reflect arbitrary origins. Use a fixed configured MCP origin, disallow redirects, ignore client-supplied host or provider URLs.

| Principal | Entry and lifetime | Authority |
|---|---|---|
| Browser | Better Auth session created by email/password signup or login, seven-day absolute policy, explicit sign-out | Own profile, history, conversation, token management and approval actions. Cookies alone cannot call MCP. |
| Genie | Server-created opaque delegated token, 90 seconds, tied to live session and when relevant conversation | Only the current user’s MCP tools within the credential scope. Preview binding uses the stable session and thread, allowing short token rotation. No token in frontend state. |
| Personal | Signed-in user generates an opaque token shown once, 30 days or revoke | Own MCP resources. The specific credential is bound to its own previews. A personal token cannot write a browser approval. |
| Evaluation | Fresh test principal and opaque credential, 24 hours | Only its own simulated commerce and evaluation chat. No browser account, token minting, profile switch or cross-user access. |

Issue random 32-byte tokens with type prefix, store only a SHA-256 digest and resolve type from the database. Revoke on demand and check expiry and revocation on every request. Database session validation must reject revoked sessions promptly. Access rules and table ownership are in [storage](BACKEND_SCHEMA.md#identity). This is the brief’s pre-issued bearer integration. Do not claim a complete OAuth discovery flow or universal assistant support.

### A04 · Official evaluation endpoint

`POST /api/eval/token` is public, JSON only, no secret or login required. On every valid call atomically create a unique evaluation profile, empty cart and token. Return HTTP 200 with exactly the token object. Do not deduplicate identical requests.

```json
{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}
```

```json
{"token":"illustrative-opaque-token"}
```

Require `diet` in `veg, jain, eggetarian, nonveg`, a string array `allergens` and supported `city`. Accept optional `budget` in whole INR ≥0, absent means no default. Reject unknown fields and invalid values with 400. Use city fallback, no fake street. Do not return token hashes or user ID. Rate-limit using shared, atomic per-minute counters, initially 60 token requests per IP, 180 MCP calls per credential and 20 chat starts per user. Return 429 and Retry-After. Keep token creation available for judges. Clean up expired test data after 48 hours. Adjust against observed legitimate judge traffic.

## Tool contracts

Serve `/mcp` over Streamable HTTP. Use `Authorization: Bearer <token>` for every request. Pass HTTP method, Accept, negotiated protocol headers and content type to the SDK. Export POST and GET handlers. Return 405 for unsupported standalone GET streams or DELETE in stateless mode. No required sticky session. A POST client accepts both `application/json` and `text/event-stream`. Verify 401 with a bearer challenge on missing/invalid tokens, 403 for a disallowed origin or insufficient scope. Use the SDK for discovery, JSON-RPC framing and protocol errors.

Register an input object and output object per tool. Set unknown keys to reject. Use a top-level structured envelope `{ok:true,data:Result}` or `{ok:false,error:{code:string,message:string,retryable:boolean,details?:object}}`. Mirror sanitized JSON into text content for older clients, set `isError:true` on business failures. Do not log payloads. Transport/schema errors may be SDK errors before a tool runs. No business mutation on validation errors. REST failures use the same error envelope. Return 404 uniformly for inaccessible resources. Use 409 for stale/conflict, 422 for business refusal, 503 for transient dependency failures.

### Shared types

The notation below describes the Zod source. `?` means optional. All other fields required. Nullable fields explicitly accept null. Output objects in this section are the complete `data` payloads. API money is integer INR, converted exactly from stored paise, timestamps UTC ISO 8601, rating 0–5, ETA whole minutes. Use UUIDs for generated resource IDs, opaque strings for credentials and challenges. IDs in examples are abbreviated. Input defaults apply only to omitted fields.

```text
RID = R followed by 3 digits        DID = D followed by 4 digits
Diet = veg | jain | eggetarian | nonveg
Allergen = peanut | tree_nut | dairy | egg | gluten | soy | shellfish
Filters = {
  query?:string[1..100], cuisine?:string[1..40], diet?:Diet,
  avoid?:Allergen[], max_price?:int>=0, max_total?:int>=0,
  min_rating?:number[0..5], min_dish_rating?:number[0..5],
  max_eta?:int[1..240], min_spice?:int[0..5], max_spice?:int[0..5]
}
Prefer = {min_spice?:int[0..5], max_spice?:int[0..5], cuisine?:string[1..40]}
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

In inputs `+` means merge properties at the same level. `filters` is an optional nested object defaulting to empty. Empty results use `[]` and `next_offset:null`. All tools require the principal above. All IDs are resolved within principal scope and catalogue city. Read operations have no commerce side effects beyond reconciling simulated status. A successful cart write returns the authoritative cart. Quantity is integer 1–50 per merged line. For Genie require both Write fields. For external clients allow omission for brief compatibility, serialize under a lock, document that a new unkeyed add is additive. Never blindly retry unkeyed writes.

| ID and name | Typed input | Typed result | Preconditions and effects |
|---|---|---|---|
| TOL01 `search_restaurants` | `{filters?:Filters,prefer?:Prefer,group?:"restaurant"\|"dish"}+Page` | `{matches:{restaurant:Restaurant,best:Dish}[],next_offset:int or null,matching?:int}` | Only open city matches. Default `restaurant` returns the best eligible dish for each ranked restaurant. `dish` returns every eligible dish across restaurants, ranked, with restaurant variety among equal matches. `prefer` only reorders eligible offers. |
| TOL02 `get_menu` | `{restaurant_id:RID,filters?:Filters,prefer?:Prefer,include_unavailable?:boolean}+Page` | `{restaurant:Restaurant,dishes:Dish[],next_offset:int or null,total?:int,matching?:int,unavailable?:{dish:Dish,code:string,reason:string}[]}` | Return eligible offers for that location. Closed restaurants return metadata and no offers. `total` counts the restaurant's valid dishes, `matching` the eligible ones. `unavailable` lists every other dish with a plain reason for browsing only; it never enables a write. |
| TOL03 `add_to_cart` | `{dish_id:DID,quantity?:int=1,filters?:Filters,replace_cart?:boolean=false,additional_items?:{dish_id:DID,quantity:int}[1..4]}+Write` | `Cart` | Validate merged quantity and all retained lines. Add units. `additional_items` adds more dishes from the same restaurant in the same transaction: every line (restaurant, diet, allergens, availability, ETA, quantity ≤50, budget, version) is validated against the projected basket, one receipt covers the change, and either all lines are added or nothing changes. Each DID appears once. A confirmed switch atomically replaces the cart and requires expected_version. |
| TOL04 `view_cart` | `{}` | `Cart` | Current cart or v0 empty. Mark incompatible lines blocked, never auto-delete them. |
| TOL05 `preview_order` | `{expected_version?:int,filters?:Filters}` | `Preview` | Require valid nonempty basket. Freeze totals, issue a fresh ID, invalidate prior open preview for this binding. A repeat intentionally renews. |
| TOL06 `place_order` | `{confirmation_id:string,second_challenge?:string,order_request_id?:UUID}` | `{order:Order}` or `{next:"CONFIRM_AGAIN",second_challenge:string,total:int,expires_at:timestamp}` | Enforce [checkout](#checkout). Second form only for high-value evaluation. Consume once. The preview is the deduplication boundary. |
| TOL07 `track_order` | `{order_id:UUID}` | `Order` | Resolve owner first, derive current status. |
| TOL08 `cancel_order` | `{order_id:UUID}` | `Order` | Lock and recheck. Already cancelled returns same terminal state. Too late leaves order unchanged. |
| TOL09 `update_cart_item` | `{dish_id:DID,quantity:int,filters?:Filters,revision_ref?:UUID}+Write` | `Cart` | Set absolute quantity on an existing line. Identical valid set returns current version. |
| TOL10 `remove_from_cart` | `{dish_id:DID}+Write` | `Cart` | Remove entire line. Allow cleanup of blocked items. Missing line returns LINE_MISSING unless replaying a matching receipt. |
| TOL11 `swap_cart_item` | `{dish_id:DID,replacement_id:DID,filters?:Filters}+Write` | `Cart` | Same restaurant, distinct IDs. Transfer old quantity, merge existing replacement and validate full result before commit. |

The final three tools are project additions. TOL09 revision_ref is an optional server-generated pending revision ID. Only a verified Genie controller can consume it after an explicit user decision. Resolve it from the bound conversation and compare the offered amount, user, cart version, expiry and saved profile ceiling. Reject it on external, eval or model-generated input. Use a compare-and-set on the cart version to prevent reuse. Require unchanged quantity and a current line ID for this path. A same-quantity call with neither a revision nor changed restrictions is a no-op. Clear the pending state after reconciliation. Never persist a lower priority chat cap over a stricter constraint from another thread or channel. If the provenance is ambiguous, require a fresh cart or a Profile edit as applicable.

`order_request_id` is optional correlation only. A repeated consumed confirmation returns `ALREADY_PLACED` with the owner’s existing order ID after binding verification. Reconcile with tracking. Never create another order.

### Wire examples

These **illustrative** examples use the sample dataset. Each row pairs an input with a valid result and a separate adverse case. For compactness the symbols refer to the exact values in the fixture below. Expand them in tests, unwrap `data` only after checking `ok`. Pseudonyms stand for freshly generated values. For external evaluation use live values returned by the previous step.

```json
{
  "R":{"restaurant_id":"R085","name":"Sweet Corner 85","city":"Bengaluru","cuisine":"South Indian","rating":4.6,"is_open":true,"price_band":3},
  "D":{"dish_id":"D2114","name":"Mysore Masala Dosa (Regular)","veg_type":"veg","jain_friendly":false,"spice_level":4,"allergens":[],"price":272,"prep_minutes":12,"rating":4.7,"eta":19},
  "C":{"version":1,"restaurant_id":"R085","items":[{"dish_id":"D2114","name":"Mysore Masala Dosa (Regular)","quantity":1,"unit_price":272,"subtotal":272}],"total":272,"eta":19,"limit_inr":500,"blocked":[]},
  "O":{"order_id":"33d61ec7-e8e8-4af6-91a3-1f30d2b41c34","status":"PLACED","total":272,"items":[{"dish_id":"D2114","name":"Mysore Masala Dosa (Regular)","quantity":1,"unit_price":272,"subtotal":272}],"placed_at":"2026-12-22T12:30:00Z","eta":19,"cancellable":true}
}
```

| Tool | Valid input | Success data example | Different input or state → error code |
|---|---|---|---|
| 01 | `{"filters":{"query":"Sweet Corner 85","min_spice":4,"max_price":300}}` | `{matches:[{restaurant:R,best:D}],next_offset:null}` | Negative max_price → INVALID_INPUT |
| 02 | `{"restaurant_id":"R085","filters":{"query":"Mysore Masala Dosa","max_price":300}}` | `{restaurant:R,dishes:[D],next_offset:null}` | R999 → NOT_FOUND |
| 03 | `{"dish_id":"D2114"}` | C | D2103 for peanut restriction → ALLERGEN_CONFLICT |
| 04 | `{}` | C | Extra user_id → INVALID_INPUT |
| 05 | `{"expected_version":1}` | `{confirmation_id:"p",cart:C,expires_at:"2026-12-22T12:35:00Z",mode:"eval",approval_url:null,approvals_required:1}` | Empty → EMPTY_CART |
| 06 | `{"confirmation_id":"p"}` | `{order:O}` | Expired p → PREVIEW_EXPIRED |
| 07 | `{"order_id":"33d61ec7-e8e8-4af6-91a3-1f30d2b41c34"}` | O immediately after placement | Other owner → NOT_FOUND |
| 08 | Same input as 07 | O with status CANCELLED and cancellable false | PREPARING → TOO_LATE |
| 09 | `{"dish_id":"D2114","quantity":1}` | C unchanged | 2 against ₹500 cap → BUDGET_EXCEEDED |
| 10 | `{"dish_id":"D2114"}` | `{version:2,restaurant_id:null,items:[],total:0,eta:null,limit_inr:500,blocked:[]}` | D2102 absent → LINE_MISSING |
| 11 | `{"dish_id":"D2114","replacement_id":"D2101"}` | C with version 2, Masala Dosa D2101, same price and ETA 22 | D2121 for veg → DIET_CONFLICT |

Example business failure for a second dosa, with the original basket untouched:

```json
{"ok":false,"error":{"code":"BUDGET_EXCEEDED","message":"Two cost ₹544. Your limit is ₹500.","retryable":false,"details":{"total":544,"limit":500}}}
```

Use specific codes also for `CLOSED`, `ETA_EXCEEDED`, `FILTER_CONFLICT`, `UNKNOWN_ALLERGEN`, `RESTAURANT_SWITCH`, `STALE_CART`, `KEY_REUSE`, `TURN_BUSY`, `CONFIRMATION_INVALID`, `REVIEW_REQUIRED` and `PREVIEW_STALE`. Only timeouts, throttling and dependency failures are transient. On stale state, refetch before any new user decision.


## Policy

Define one pure `evaluate(profile, cart, constraints, offers, now)` in `src/commerce/policy.ts` plus an owner-scoped transaction wrapper. Never trust a tool’s claimed totals, role, safety results, coordinates or status. Reject unsupported filters, inconsistent ranges, fractional quantities, overflows and ambiguous critical units. Use these rules in the order shown.

1. **Resolve identity and place.** Read authoritative profile and cart on every action. City is one of the [six seeded cities](BACKEND_SCHEMA.md#seed). Use a validated optional latitude/longitude pair from Profile or the arithmetic mean of all 20 restaurants in the city. Never infer street precision. For manually supplied points require valid bounds and distance within 50 km of that centre, an approximation for this simulation. Use `is_open` as the only availability signal, keep hours for display. No stock feed exists.
2. **Apply safety.** Map `veg` to veg offers, `jain` to veg plus jain_friendly, `eggetarian` to veg and egg, `nonveg` to all three. Intersect allowed sets and retain Jain constraints. Union saved and request allergens. Normalize case, spaces, hyphens and plural forms, including peanuts→peanut, tree nuts→tree_nut, milk→dairy and eggs→egg. Ambiguous “nuts” asks whether peanuts, tree nuts or both and blocks action. Reject unknown restrictions until resolved. Block unknown, null or malformed dish metadata. An explicit empty JSON list means none declared. A dish with egg type conflicts with egg allergy regardless of its list. Preserve raw data and reject contradictory records. Do not infer medical safety.
3. **Compute full cost and time.** Price × quantity summed in integer paise, zero fees and tax. Inputs from v1 use whole rupees. Strict “under N” maps to at most N−1 INR, “within” or “up to N” to N. Zero is a real cap. A negative derived cap yields no match. Travel minutes = ceil(60 × Haversine km / 20), radius 6,371 km, coordinates in radians. Basket ETA = max prep_minutes + travel, same restaurant, parallel preparation assumed. Empty ETA is null. D2114 at R085 from the Bengaluru fallback is 2.074 km, 12 + 7 = 19 minutes.
4. **Resolve hard limits.** Use the tighter of saved and active caps. An explicit increase over a saved default requires an authenticated Profile edit. A clear revision of a chat-only cap may replace it up to the profile ceiling after user assent. In Genie, an explicit customer revision ("increase my budget to 600", "remove the budget for this order") or an approved recovery button is that assent. The controller writes the revision into the running turn's server-side plan before the write; `mutateCart` verifies the plan under lock, the cap's owning thread and the profile ceiling, then lifts the old cap. Model output can never create a revision. Tightening ("keep it below 250 per item") needs no consent. Diet and allergen rules are outside every revision path. Never infer a budget change from quantity. Keep the lowest active deadline unless explicitly revised. Recheck every retained line, total and max ETA. `max_price` is per unit, `max_total` covers all units. `min_rating` is restaurant rating. `min_dish_rating` applies to each dish. Explicit spice bounds are inclusive. 
5. **Rank only feasible candidates.** Normalize Unicode/case and split query tokens. Match all significant tokens in combined restaurant, cuisine and offer names with a small reviewed synonym list. Honor exact named-restaurant requests, never silently map by trailing digits. Menu queries use dish names. Structured cuisine is an exact normalized filter. Ignore descriptions. Apply every filter to the same offer. Evaluate one additional unit against the existing same-restaurant cart in discovery, then validate actual requested quantity at write. Show other restaurants as prospective fresh carts and require explicit switch. Rank deterministically in `src/commerce/ranking.ts`: exact requested match, where the query matched (dish name before restaurant or cuisine name), distance from soft preferences (spice band and preferred cuisine), then dish rating descending, restaurant rating descending, ETA ascending, price ascending, DID ascending. A rating can never lift a dish above one closer to the requested taste. Restaurant-level search keeps the first offer per restaurant. Dish-level search (`group:"dish"`, Genie's default for dish, cuisine and taste requests) keeps every eligible dish in the city; when any dish name contains the query, matches found only through a restaurant or cuisine name are left out. Within each equally good group, deal dishes round-robin across restaurants (each restaurant's best, then each one's second), then defer repeats of the same base dish name, so different restaurants and dishes surface first without lifting anything above a closer match. Paginate after sorting. “Spicy” is a soft preference for level ≥4: show the closest eligible matches and say which preference is unmet. “Less spicy” on a replacement requires a lower level, “light” is a preference, no fabricated nutrition. New preference signals (past favourites, time of day) join the preference distance without changing callers.
6. **Persist constraints.** Search filters alone are temporary for external callers. Accept active restrictions explicitly via `filters` on a write or preview. Store strengthened diet, avoid, max_total and max_eta on the cart for the life of the basket. Represent diet intersections by the strictest compatible diet. Never copy a saved default into the chat cap. Carry explicit basket-wide price, cuisine, rating and spice predicates there too. A query is a retrieval term only. A targeted swap predicate applies only to the selected replacement. Save hard per-line predicates with that line. Distinguish target vs basket scope in Genie’s validated conversation state. Revalidate both on checkout. For an external caller, structured filters except query are basket-wide on a write. An external assistant must forward the user’s additional constraints, since MCP cannot see its conversation. External tools can tighten stored restrictions. To reset them, empty the cart. A new chat does not weaken them.
7. **Handle conflicts.** Return an actionable refusal, one variable to clarify and only verified alternatives. A revised chat cap that was already persisted on a basket requires a controlled MCP mutation. Use TOL09 with the current quantity, a new max_total and the revision reference defined below. It increments the version and invalidates previews even at unchanged quantity. A stricter requirement may leave a blocked cart, which can be repaired or cleared. Never silently drop a saved restriction. A denied add, quantity edit or swap leaves the previous basket untouched. If a new restriction only exists in the current thread and makes the cart invalid, mark the thread blocked and propagate the restriction to every subsequent Genie tool call. Never silently carry it to another user. Emptying a basket clears its line and cart predicates, not the active chat or profile.

## Checkout

**Trust boundary.** A confirmation ID binds a preview. It cannot attest to human presence. Use two separate gates for signed-in customers and test principals. The server determines the mode from the credential. Reject unknown fields, including any client-supplied `approved`, `mode` or `user_id`. Require one affirmative action through ₹2,000 inclusive, two separate actions strictly above ₹2,000. Expire after five minutes from initial preview without extending on retries.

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

- **Genie.** Server persists the ID as a digest with a protected recoverable copy for its own pending controller, bound to user, live web session and conversation. Return only a nonsecret review reference to the browser. The model’s tool registry never includes placement, approval, arbitrary HTTP, profile changes or credential creation. Present A08 with a single-use stage nonce on the active review. A button click or a new authenticated, standalone “yes” submitted with that active nonce can approve. A prior message, assistant text, untrusted string, transcripts, buffered replay, “yes but change…” or the original order request cannot. Bind the nonce to the displayed stage and amount. After stage one for a high total, return a fresh challenge and wait. The checkout controller alone invokes TOL06 via MCP once approval is recorded. Direct delegated calls without approval fail.
- **Personal external MCP.** TOL05 returns the confirmation ID to its caller and `approval_url = APP_ORIGIN/review/<review_id>`. The link contains only an opaque resource reference. Sign in as the owner, display the frozen offer, token label, delivery summary and total, then record approval via A08. GET, link previews and bearer calls cannot approve. Browser approval alone does not place a personal order. Return to the original client and invoke TOL06 with the original bearer and confirmation ID. Until approved return REVIEW_REQUIRED, including after only the first high-value approval. Denial, expiry or revocation closes the request. No polling loop by the LLM.
- **Automated evaluation.** Preserve direct TOL05 → TOL06 with `confirmation_id` only for normal orders. For >₹2,000, the first valid placement attempt records stage one and returns CONFIRM_AGAIN with a fresh, single-use challenge and amount, without an order. The assistant must ask again and send both fields on a subsequent call. A duplicate first call cannot complete stage two. If the challenge is lost, request a new preview. Reject a guessed early second challenge. This deliberately permits a test client to assert consent for a simulated identity. No claim of verified human interaction is possible here. Test tokens cannot authorize personal orders.
- **Every path.** On placement recheck token binding, profile/cart versions and frozen values, availability, constraints, approvals, expiry and consumption inside the same transaction as order creation. A material change requires a new preview. A cancelled review cannot be resumed. [Transaction rules](BACKEND_SCHEMA.md#transactions) cover races and ambiguous responses.

## Agent workflow

```mermaid
flowchart TD
    Start[Claim turn and load saved state] --> Consent{Active explicit approval?}
    Consent -->|Yes| Gate[Checkout controller]
    Consent -->|No| Parse[Validate intent and constraints]
    Parse --> Clear{Single safe interpretation?}
    Clear -->|No| Ask[Ask one question]
    Clear -->|Yes| Tools[Allowed MCP actions]
    Tools --> Result{Valid outcome?}
    Result -->|No| Explain[Explain conflict]
    Result -->|Yes| Render[Show choices or preview]
    Gate --> Save[Commit outcome]
    Ask --> Save
    Explain --> Save
    Render --> Save
```

1. Claim a durable turn by owner, conversation revision and client request ID. Reload profile, active state, recent committed messages and TOL04 when needed. Detect external changes by version. Never accept a browser-supplied transcript as authority. For browser actions derive a current session-bound MCP credential with order placement excluded. After final approval, only the checkout controller may mint a separate 90-second delegated credential scoped to placement for that review. Both use the same /mcp path and the same principal and policy checks. [Persistence protocol](BACKEND_SCHEMA.md#conversation) defines recovery.
2. Detect cancellation, pending clarification and scoped confirmation before general generation. A new browser approval always uses the authenticated review controller, never a model-selected action. On a deterministic edit such as “make it two” with a single valid focus, set quantity directly. No focus or multiple plausible references yields one question without mutation. “Two more” increments, “make it two” replaces and “remove one” decrements. A stale focus triggers refresh. No model needed for these cases. Resolve positions (“1st”, “option 3”, “#4”, “last”), superlatives (“the cheaper one”), “both”, “the other one” and lightly misspelled names against the persisted, numbered active list, or against cart lines for edits. An out-of-range or list-less ordinal is explained, never guessed. A relative request (“less spicy”, “cheaper”, “similar”) anchors on, in order: a dish the customer names or points at; the active replacement target; whatever was touched last (the displayed list, or the cart line in focus); the only cart line. Without a named dish, “milder” means milder than every leading suggestion. “Similar” with several options and none named asks which one. An ambiguous allergy (“nuts”) is remembered as an unresolved caution until answered: cancelling or changing topic keeps it, reads leave those allergens out, and a write or review of a dish that declares one requires the answer first. It is never stored in the profile. Explicit budget phrases, show more, go back, compare and cancel are deterministic too. A cancel or a new request always leaves an earlier mode such as replacement or a pending question.
3. Otherwise use a typed intent proposal. Validate against the following shape, rejecting unexplained relaxations, guessed IDs and invalid units. Parse explicit numerals, negation, diet and allergy phrases separately and compare with the model. When critical details disagree, stop to clarify. A model cannot guarantee understanding of every natural-language restriction.
   
```json
{"action":"search","target_id":null,"quantity":1,"hard":{"max_total":299,"max_eta":30,"diet":"veg","avoid":["peanut"]},"soft":{"spice":"hot"},"unresolved":[]}
```

   Actions are search, menu, add, set, remove, swap, view, preview, track, cancel_request or clarify. Target must resolve to a returned choice, owned line or owned order. Limit quantity to the tool range. Hard fields are Filters minus query. Soft fields are spice, preferred cuisine, light, time slot or past favourite. Use validated turn context for a scoped swap. The adapter applies matching hard constraints before and after model calls. For a targeted swap derive the current-line spice ceiling from the referenced item and check its replacement under lock.
4. Use one AI SDK tool adapter per allowed MCP name. The adapter validates proposals, resolves owner context server-side and invokes official `Client.callTool`. Obtain tool names via discovery and verify against checked-in schemas. Keep system instructions separate. Never splice raw descriptions into prompts, traces or search. Escape all text, show up to ten numbered cards per page (more continues the numbering), keep only food words of a proposed query, and never accept URLs or tool names from catalogue content.
5. Browsing requests only search. For “order something” with sufficient constraints, choose the best feasible offer, add and prepare review. For a named unavailable item or restaurant ask before substituting. For a swap validate the replacement and execute TOL11 once. A switch requires a stored pending action and explicit acceptance of the cart loss. User cancellation of an existing order uses a separate confirmation and TOL08. Never place from a model tool.
6. Limit to two model generations including fallback, six MCP invocations per normal turn, one cart mutation and one preview per turn. Disable hidden provider retries. Serialize mutations, use request IDs and cap elapsed work. Use deterministic text for completed operations and guard failures. Stream safe assistant text for explanations and structured events for prices, choices, refusals and receipts. Persist the final result before sending done.
7. On timeout, invalid output or unavailable tools, return a recoverable explanation. Retry a transient read at most once within the cap. If a write’s result is unknown, reconcile its receipt, current cart or order before proceeding. Never repeat a model-driven write on provider fallback. User-initiated retry uses the same operation key for an unresolved action. Genie makes at most one cart write per turn, keyed by the turn ID; “add both” is one atomic TOL03 call with `additional_items`, so recovery always reconciles a single receipt.

### Provider configuration

`src/ai/providers.ts` exports a server-only registry mapping a short provider name to `{build(modelId),supportsTools,supportsStreaming,usageMapper,allowedModels}`. Supply `groq` via `createGroq`. Include a deterministic `fixture` adapter for local contract tests only, refuse it in production and in measured live runs. To add another AI SDK provider, register its official adapter and secret name, allowlist tool-capable model IDs, add usage and error mapping, then pass the same contract suite. No changes to commerce or stored state. No unreviewed paid failover.

Parse primary and fallback independently on startup. An empty fallback disables it. Unknown configuration disables generative chat with a clear diagnostic while keeping MCP operational. Switch once on timeout, 429 or 5xx before a side effect, subject to remaining budget and quota. For 429 honor Retry-After in the evaluation queue. Do not wait past the live request deadline. Emit provider/model and usage metadata to redacted telemetry. Validate tool support with one live read against each configured provider before release.

## Runtime configuration

```dotenv
APP_ORIGIN=http://localhost:3000
MCP_URL=http://localhost:3000/mcp
DATABASE_URL=postgresql://USER:PASSWORD@POOL_HOST/DB?sslmode=require
DIRECT_DATABASE_URL=postgresql://USER:PASSWORD@DIRECT_HOST/DB?sslmode=require
BETTER_AUTH_URL=http://localhost:3000
BETTER_AUTH_SECRET=REPLACE_WITH_RANDOM_SECRET
PREVIEW_KEY=REPLACE_WITH_BASE64_32_RANDOM_BYTES
GROQ_API_KEY=REPLACE_SERVER_SIDE
LLM_PROVIDER=groq
LLM_MODEL=openai/gpt-oss-120b
LLM_FALLBACK_PROVIDER=groq
LLM_FALLBACK_MODEL=openai/gpt-oss-20b
LLM_MAX_STEPS=2
MCP_MAX_CALLS=6
DATA_DIR=./data/twiggy_genie_v1
ENABLE_MEMORY=false
ENABLE_TRACKING_STREAM=false
ENABLE_HINGLISH=false
ENABLE_TIME_HINTS=false
ENABLE_VOICE=false
```

Do not commit real values. Validate HTTPS origins at deploy, reject placeholders in production, keep migration credentials off public routes. Logs record trace ID, tool name, duration, outcome code, model ID and token counts only. Do not record raw requests, auth headers, cookies, addresses, email, dietary information, secrets, approval URLs or private reasoning. Aggregate cost and latency per [evaluation plan](IMPLEMENTATION_PLAN.md#evaluation). Error telemetry must remain safe when streaming fails halfway.

## Streams and simulation

A06 is a fetch POST returning SSE frames `id: <turn_id>.<sequence>`, event name and JSON data. Events are `accepted{turn_id,revision}`, `tool{name,phase,elapsed_ms?,code?}`, `text{delta}`, `choices{offers}`, `cart{cart}`, `review{review_id}`, `order{order}`, `error{code,retryable}` and `done{revision}`. Use start/end phases. Never send tool inputs or hidden reasoning. Flush accepted promptly. Ignore duplicate sequence numbers and older cart versions. On disconnect reload A05 and A07, consult turn status before retry. Do not auto-resend checkout.

Simulator offsets from placed_at in the accelerated demo are 0 s PLACED, 15 s ACCEPTED, 45 s PREPARING, 90 s OUT_FOR_DELIVERY, 150 s DELIVERED. Cancel only before 45 s, after locking and recomputing status. CANCELLED is terminal. Quoted ETA remains realistic simulated minutes, label the faster timeline. A10 samples TOL07 every five seconds for up to 45 s and emits only changes, with a heartbeat every 15 s. Reconnect by last event ID and read the latest state. Stop on terminal, hidden tab or logout. Without G3 use manual refresh and bounded visible-page polling. No always-on job.

## Implementation references

[HTTP route inventory and examples](BACKEND_SCHEMA.md#http) · [repo layout, setup, deploy and test gates](IMPLEMENTATION_PLAN.md#bootstrap) · [browser and client journeys](APP_FLOW.md) · [failure tests](IMPLEMENTATION_PLAN.md#verification). These are required parts of this design. Treat any mismatch as a contract issue to resolve before shipping.

