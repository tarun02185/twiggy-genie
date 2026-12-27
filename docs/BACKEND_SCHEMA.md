# Database and API contracts

[Architecture and MCP](../ARCHITECTURE.md) · [Journeys](APP_FLOW.md) · [Interface](UI_UX_DESIGN.md) · [Verification](../README.md#verification)

The Drizzle definitions in [src/db/schema](../src/db/schema/) and four SQL migrations in [drizzle](../drizzle/) define 17 application tables. `0000_p02_identity_catalogue` includes carts, `0001_p03_durable_discovery` adds threads and turns, `0002_p04_cart` adds lines and edit receipts, and `0003_p05_checkout` adds reviews and orders. Later features use existing columns and derived reads. No separate taste profile, tracking event log, payment, audio or embedding table.

## Ownership map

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


Verification records and rate counters stand alone. Registration precedes profile creation. Evaluation profiles have no login. Repositories enforce ownership with scoped predicates and composite foreign keys. A caller cannot choose an owner. The diagram shows application cardinalities, including one cart per initialized profile.

## DDL conventions

SQL names below use `?` for nullable, `=` for default, `U` for unique, `ts` for timestamptz, `now` for now(), `uuid` as a default for gen_random_uuid(), and `owner` for `owner_id uuid REFERENCES profiles(id) ON DELETE CASCADE`. Other columns are required. Conversation and checkout timestamps use millisecond precision. Foreign keys use NO ACTION unless marked cascade. Stored money is bigint paise in whole-rupee increments. Wire money is whole INR.

### Identity

```text
user
  id text PK, name text, email text U, email_verified boolean=false,
  image text?, created_at ts=now, updated_at ts=now
session
  id text PK, user_id text FK user.id cascade, token text U, expires_at ts,
  ip_address text?, user_agent text?, created_at ts=now, updated_at ts=now
account
  id text PK, user_id text FK user.id cascade, account_id text, provider_id text,
  access_token text?, refresh_token text?, id_token text?, scope text?, password text?,
  access_token_expires_at ts?, refresh_token_expires_at ts?, created_at ts=now, updated_at ts=now
  U(provider_id,account_id)
verification
  id text PK, identifier text, value text, expires_at ts, created_at ts=now, updated_at ts=now

profiles
  id uuid PK=uuid, auth_user_id text? U FK user.id cascade, kind text,
  city text, address text?, lat numeric(9,6)?, lng numeric(9,6)?,
  diet text, allergens text[]='{}', budget_paise bigint?, revision int=0,
  created_at ts=now, updated_at ts=now
credentials
  id uuid PK=uuid, owner, kind text, digest bytea U, label text?,
  session_id text? FK session.id cascade, conversation_id uuid?,
  scope text, review_id uuid?,
  created_at ts=now, expires_at ts, revoked_at ts?
rate_windows
  bucket text, subject_digest bytea, minute ts, hits int=1,
  PK(bucket,subject_digest,minute)
```

- Better Auth owns the four text-ID tables. Account and session index `user_id`, verification indexes `identifier`. Passwords and auth tokens stay outside profile responses. Email/password signup auto-signs in. [Session and bearer boundaries](../ARCHITECTURE.md#identity-and-http) apply to each request.
- `web` requires an auth user and a trimmed address of 1–240 characters. `eval` has neither. Profile revisions are nonnegative. City, diet and allergen domains follow [shared types](../ARCHITECTURE.md#shared-types) and the six cities below. Arrays exclude nulls. The API normalizes case, spaces, hyphens, peanuts, tree nuts, milk and eggs, sorts and deduplicates up to 50 supplied entries. Unknown values fail validation.
- Coordinates must be paired, within ±90/±180 and, for web saves with a point, within 50 km of the catalogue city centre. Null selects the city estimate. Optional budget spans ₹0–10,000,000.
- `genie` requires a session. Standard delegation may carry a thread. Place scope requires both thread and review. Composite owner/thread and owner/review foreign keys cascade on deletion. `personal` and `eval` have matching scopes with no session, thread or review reference. Only personal has a printable 1–40 character label. Unique 32-byte digest, expiry after issuance, owner/kind and expiry indexes.
- `rate_windows` records positive hits by bucket, 32-byte subject digest and window start. Atomic upsert uses a minute or the shared speech day in the same indexed `minute` column. Request subjects use validated Vercel forwarding data in deployment or a shared unattributed bucket.

### Catalogue and cart

```text
restaurants
  id text PK, name text, city text, cuisine text, description text,
  lat numeric(9,6), lng numeric(9,6), rating numeric(2,1),
  open_hours text, is_open boolean, price_band smallint
dishes
  id text PK, restaurant_id text FK restaurants.id, name text, veg_type text,
  jain_friendly boolean, spice_level smallint, allergens text[], price_paise bigint,
  prep_minutes smallint, rating numeric(2,1), U(restaurant_id,id)
carts
  owner PK, restaurant_id text? FK restaurants.id, version int=0,
  hard jsonb='{}', cap_thread_id uuid?, updated_at ts=now, U(owner_id,restaurant_id)
cart_items
  owner_id uuid, restaurant_id text, dish_id text, quantity smallint,
  price_paise bigint, predicates jsonb='{}', PK(owner_id,dish_id),
  FK(owner_id,restaurant_id) carts(owner_id,restaurant_id) cascade,
  FK(restaurant_id,dish_id) dishes(restaurant_id,id)
receipts
  owner, request_id uuid, operation text, input_digest bytea, result jsonb,
  created_at ts=now, PK(owner_id,request_id)
```

IDs, diet flags and numeric ranges follow [tool types](../ARCHITECTURE.md#shared-types). Jain-friendly implies veg. Spice includes zero, preparation 1–240 minutes, price band 1–4, quantities 1–50 and prices positive. City/open/cuisine/rating and restaurant/price indexes support discovery. Duplicate names remain distinct. `receipts.created_at` is indexed.

`hard` and `predicates` are JSON objects for basket-wide and line-specific constraints. `cap_thread_id` references an owned conversation. Total and per-unit caps share this provenance. External or mixed contributions can leave a cap without a revising thread. A null restaurant requires empty hard constraints and no cap owner. Composite references keep all lines at one restaurant. Version starts at zero. Cart edit receipts deduplicate requests and are separate from customer order receipts.

### Conversation

```text
conversations
  id uuid PK=uuid, owner, title text, revision int=0, state jsonb,
  created_at ts=now, updated_at ts=now, U(owner_id,id)
turns
  id uuid PK=uuid, owner_id uuid, conversation_id uuid, client_id uuid,
  base_revision int, input_digest bytea, user_text text, status text,
  plan jsonb?, assistant_text text?, result jsonb?, tool_summary jsonb='[]',
  usage jsonb='{"models":[]}', lease_until ts?, created_at ts=now, finished_at ts?,
  FK(owner_id,conversation_id) conversations(owner_id,id) cascade,
  U(owner_id,conversation_id,client_id)
```

Indexes order threads by owner and descending update time/ID, turns by owner, conversation and descending creation time/ID. One partial unique index allows a single `running` turn per thread. Running requires lease and no finish time. `complete`, `failed` and `interrupted` require finish time and no lease. Input digest is 32 bytes.

**State version 1** is parsed in `src/contracts/chat.ts`. Older optional fields default to null. The browser receives a projection, never the worker plan.

| State | Contents and lifetime |
|---|---|
| `schemaVersion, profileRevision, cartVersion` | Versions used to detect context changes. Conversation revision is a separate SQL column. |
| `hard, soft, budgetOrigin, locale` | Filters without query, optional hot/mild spice, light, cuisine and meal, budget origin message/revision or null, language en/hi-Latn. |
| `choices, focus, topic, replace` | Up to 60 dish IDs, focused dish or null, list/cart topic, active swap source with dishId, restaurantId, quantity and name. |
| `list, previousList` | Recommendations, menu or replacements. Revealed compact `items` carry IDs, names, price, spice, rating, ETA and optional reason/badge. Request retains query, preference, grouping, restaurant/source, temporary filters, exclusions or milder constraint. Also title, next_offset, optional counts, welcome and batchStart. Server-only `hidden` (up to 25 offers) and `basis` are stripped on both lists. |
| `pending` | One versioned question with expiresAt in epoch ms. `clarify` stores operation, IDs, quantity and optional reviewAfterChoice. `switch` holds dish, units, extras, session binding and optional dialog marker. `revise_limit` carries ID, session binding, key, amount or null and optional follow-up edit. `cancel` identifies an order. `restriction` stores a question. Treat binding fields as private, never as proof of authority. |
| `caution, reviewId, lastOrderId` | Unresolved allergen list and question survive changes of topic and context. Review and order references are UUIDs or null. No confirmation ID in state. |

**Turn lifecycle** in `src/db/repositories/conversations.ts` and `src/app/api/chat/route.ts`

1. Lock the owned room and reconcile expired work. Check client UUID and parsed input digest before revision. Identical finished input replays the saved result, different input gives KEY_REUSE. Active work gives TURN_BUSY. An old revision gives STALE_CONVERSATION. Welcome requires revision zero.
2. Claim a 45-second lease. Reconstruct shown offers from up to 12 recent completed results. A changed cart clears obsolete focus, replacement and ordinary pending decisions. A changed profile clears lists too. Preserve hard and soft constraints, caution, unresolved restriction, locale and last order as applicable. Do network work outside the transaction.
3. Checkpoint replacement lookup, cart edit and/or control intent (preview, decide, cancel). An edit uses the turn UUID as its one request key. Its plan can include a verified revision, profile/version checks and targeted spice requirement. A direct cart action (A07) uses its client UUID and coordinates with the locked conversation. It does not insert a chat turn.
4. Finalize only against the same unexpired lease and base revision. A concurrent profile/cart mismatch can produce STALE_CONTEXT with safety state retained. Save text, result, safe tool summary and model usage, increment revision, clear lease and publish the result. A first offer can supply the thread title.
5. On uncertain edits preserve attempts and check again. The next detail read or claim reconciles expired work with the owned edit receipt, preview, linked order or cancellation timestamp. Mark interrupted and advance revision, retaining a recovered outcome where known. Never reconstruct approval from history or automatically re-place.

Chat proposals carry a cart version and a five-minute expiry. An unresolved restriction can continue to block writes after its question expires. A direct cart switch proposal lasts 120 seconds and carries a dialog marker. Dismissing the dialog leaves the cart intact. A later chat assent cannot approve a dialog proposal.

### Previews and orders

```text
previews
  id uuid PK=uuid, owner, token_digest bytea U, encrypted_token bytea?,
  mode text, binding text, conversation_id uuid?, cart_version int, profile_revision int,
  snapshot jsonb, required smallint, approved smallint=0, stage_digest bytea?,
  stage_session text?, status text='open', created_at ts, expires_at ts,
  consumed_at ts?, U(owner_id,id),
  FK(owner_id,conversation_id) conversations(owner_id,id) cascade
orders
  id uuid PK=uuid, owner, preview_id uuid U, restaurant_id text FK restaurants.id,
  restaurant_name text, address_snapshot jsonb, total_paise bigint,
  eta_minutes int, placed_at ts, cancelled_at ts?, U(owner_id,id),
  FK(owner_id,preview_id) previews(owner_id,id)
order_items
  owner_id uuid, order_id uuid, dish_id text FK dishes.id, name text,
  unit_paise bigint, quantity smallint, metadata jsonb, PK(order_id,dish_id),
  FK(owner_id,order_id) orders(owner_id,id) cascade
```

- One open preview per owner/binding. Genie binds session and conversation. Personal and evaluation bind the exact credential, with no conversation FK. Confirmation lookup uses a 32-byte digest. Only Genie stores a sealed recoverable copy. Stages use a digest and, for browser decisions, session binding.
- Status is open, denied, stale, expired or consumed. Only consumed has `consumed_at`. Expiry is exactly five minutes after creation. Approved is between zero and required (1 or 2). Indexes cover owner/status, expiry and orders by owner, descending placement time and ID.
- `snapshot` freezes `cart, restaurant, menu[], hard, line_predicates[], destination{city,address,lat,lng}, restrictions{diet,allergens}`. A placed order stores destination, restaurant name, positive total and ETA. Each immutable line records menu facts, predicates, hard limits and restrictions in metadata. One order per preview. Cancellation cannot predate placement. Status is derived from timestamps.

## Seed

Use the supplied ZIP’s `twiggy_genie_v1` directory outside publicly served assets. JSON is canonical. CSV is an independent type-normalized check. An audit of the supplied v1 files found matching CSV and JSON records in order, 120 unique restaurants and 3,000 unique dish IDs, no orphaned dishes and 25 offers per restaurant.

| Raw file | SHA-256 of original JSON bytes |
|---|---|
| restaurants.json | `4b5456c2fc5d90e8f641a93bf0ed376503597e3eab25f3b7b5b1142235eaed08` |
| dishes.json | `c83e1dea36bc499cc46e5b01205694a7c3315d16720ab6caea08b3ed15b15c23` |
| intents.json | `9135aee90a94cc974c912253203610d96d07e3c94f9afa4b1b42bd012df0a2bc` |

| City | Open / 20 | Fallback latitude | Fallback longitude |
|---|---:|---:|---:|
| Bengaluru | 18 | 12.9680135 | 77.587095 |
| Chennai | 19 | 13.0689295 | 80.2746715 |
| Delhi | 18 | 28.622484 | 77.214566 |
| Hyderabad | 19 | 17.3892275 | 78.4803605 |
| Mumbai | 18 | 19.058968 | 72.878222 |
| Pune | 19 | 18.51159 | 73.874473 |

`scripts/catalogue` validates the original manifests and CSV parity. The importer upserts restaurants then dishes transactionally. It preserves untrusted descriptions, duplicate names, empty allergen lists and zero spice. Availability comes from `is_open`. The v1 audit found 111 open restaurants, 25 dishes per restaurant and 40 evaluation intents. Intents stay outside runtime discovery. Repeated seed checks compare sorted counts and checksums without clearing customer records.

## Transactions

| Operation | Committed behaviour |
|---|---|
| Profile or evaluation setup | Check live identity and expected revision for profile edits. Save profile, ensure cart and invalidate reviews. Reassess contents on subsequent cart reads. The evaluation token route (A04) creates an independent profile, cart and credential together. |
| Edit | Lock profile and cart, check credential, then matching receipt before version. Check owned thread and active worker where applicable. Validate projected lines, restrictions and switch authority. Change lines and parent, increment once on material change, invalidate previews and synchronize thread state. Save keyed receipt even for a successful no-op. Removal permits cleanup of blocked baskets. |
| Catalogue coordination | Transactional validation uses a shared transaction advisory lock. The sole importer takes the matching exclusive lock. This preserves SELECT-only runtime access. Uncoordinated external changes would bypass this convention. |
| Preview and price drift | Recheck the basket and active restrictions. Stronger persisted limits can advance the cart version and invalidate all open previews. Otherwise supersede just this binding. Detected price drift at checkout refreshes line prices, advances version and invalidates stale approvals before returning refusal. |
| Challenge and decision | Lock and verify fresh snapshot, binding, session, version, stage and expiry. Issuing a challenge replaces its digest. A valid decision clears it, denies or advances once. A GET can retire expired secrets but cannot grant approval. |
| Placement | Recheck live credential, locked bound preview, current values, approvals and database time. High-value evaluation stage one only issues a challenge. Final placement inserts order and lines, consumes preview, clears secret material, stales peers, empties and versions cart and updates the bound thread. A replay yields ALREADY_PLACED with owned order ID. |
| Cancellation or revocation | Lock owned order and sample database time before cancellation. Already cancelled is idempotent. Late returns TOO_LATE. Token revocation invalidates bound personal previews. Logout invalidates session-bound Genie previews and ends delegation. |

Closing a preview clears challenge and recoverable confirmation material. Expired reviews are retired on access. Bulk retention for old identities, credentials, turns, counters and receipts is manual. No cleanup command or scheduled deletion guarantee exists.

## HTTP

All paths below are relative to the configured origin. `:id` and cursors are UUIDs. `?` marks optional input. Unless stated, use the signed-in web session and a completed profile. Browser writes require matching Origin. Conversations (A05) and chat (A06) also accept the original evaluation bearer without cookies. An Authorization header there selects evaluation authentication, never personal MCP or a cookie fallback. The evaluation token route (A04) is public. See the [eleven public MCP commerce tools (TOL01–11)](../ARCHITECTURE.md#tool-contracts).

The common JSON reader requires `application/json`, valid UTF-8 and at most 16,384 bytes. Private JSON and streams use no-store. Success shapes below are direct unless prefixed **wrapped**, which means `{ok:true,data:...}`. Typical failure is `{ok:false,error:{code,message,retryable,details?}}`. Authentication routes (A01) use `{code,message}`. Invalid input is generally 400, missing identity 401, wrong origin or incomplete onboarding 403, inaccessible resource 404, version or review conflict 409, policy refusal 422, rate limit 429 and dependency failure 503. Follow returned codes and Retry-After where supplied. Reconcile uncertain writes before retrying.

### Account and threads

| ID and route | Request → success |
|---|---|
| A01 · POST `/api/auth/sign-up/email`, `/api/auth/sign-in/email` | `{name,email,password}` or `{email,password}` → `{user:{id,name,email}}` and session cookie. Name 1–120, email up to 254, password 8–128 without trimming. |
| A01 · GET `/api/auth/get-session`, POST `/api/auth/sign-out` | Session read → `{user,session:{id,expiresAt}}` or null. Sign-out → `{success:true}` and cookie update. |
| A02 · GET, PUT `/api/profile` | Session only. GET → BrowserProfile or `{onboarding_required:true}`. PUT `{city,address,diet,allergens,budget?,lat?,lng?,revision?}` → BrowserProfile with all fields and current revision. Omit revision on creation, match on edit. Omitted or null budget clears it. Coordinate pair nullable. STALE_PROFILE 409, INVALID_LOCATION 422. |
| A03 · GET, POST `/api/tokens`, DELETE `/api/tokens/:id` | GET → `{tokens:[{id,label,expires_at,revoked}]}`. POST `{label}` → 201 `{id,token,expires_at}` once. DELETE → `{revoked:true}`. |
| A04 · POST `/api/eval/token` | `{diet,allergens,city,budget?}` → 200 `{token}` only. Budget may be omitted, never null. [Official example](../README.md#mcp-access). |
| A05 · GET, POST `/api/conversations` | GET with optional `cursor` → `{conversations:[{id,title,revision,updated_at}],next_cursor}`. POST `{}` or `{reuse_empty:true}` → `{id,revision}`. Reuse serializes on owner and looks for an untouched thread. |
| A05 · GET `/api/conversations/:id` | Optional turn `cursor` → `{id,revision,state,turns,next_cursor,receipt_ids?,evidence?}`. Pages of 20, latest first for threads and chronological within each turn page. Null cursor ends pagination. First web page with lastOrderId can include up to 20 owned orders linked by thread previews, oldest of those first. |

A public turn is `{id,user_text,status,assistant_text,result,tool_summary}`. Assistant text and result can be null. Result contains `offers`, nullable `cart` and `error`, optional `list, reasons, actions, review_id, order`. A list describes kind, start, title, next_offset and optional counts, restaurant_id, replacing and welcome. Reasons use `{dish_id,text,badge?}`. Up to four actions carry `{kind,label}`. These are historical results, distinct from current approval state.

Only evaluation detail includes `evidence:{order_count,cart_version,last_order_id,turn_usage:{models},tool_count}`. Orders and cart are owner-wide. Models and tool starts aggregate across the requested thread. Model records include provider, model, latency_ms and optional token counts, outcome and HTTP status. Count direct harness tool calls separately.

### A06 · POST `/api/chat`

Send `{conversation_id,client_id,revision,text,review_id?,stage_nonce?,selection?,voice_draft?}`. Text is nonblank, up to 2,000 characters. The route accepts `selection:{kind,ref}` with the following kinds, even though the shared input enum also declares switch, revise_limit and cancel. Those three direct kinds return ACTION_UNAVAILABLE.

| Kind | Reference and meaning |
|---|---|
| `welcome`, `more` | Browser sends `start` or `list`. Server selects the untouched welcome or current continuation. |
| `menu`, `replace` | Shown dish ID identifying the restaurant, or cart dish ID to replace. |
| `choice` | Visible option in the active add question. Cannot carry review fields. |
| `action` | Suggested action reference such as approve, decline, cheaper, search_elsewhere, cancel_replace or more. Profile uses a link. Pending-action assent cannot authorize placement. |

Only a web Genie typed decision can use the displayed review ID and current nonce. A voice draft requires a valid signed reference for this owner, session and conversation, with no review fields or selection. Invalid combinations, disabled voice and expired drafts return 422.

A successful POST opens fetch SSE with IDs `<turn_id>.<sequence>` and JSON data. Route limit 60 s, work signal 30 s. The response streams progress and then the completed result. It currently emits the reply as one text delta.

| Event | Data |
|---|---|
| `accepted` | `{turn_id,revision}` before work or replay |
| `tool` | `{name,phase,elapsed_ms?,code?}`, start/end |
| `eval_review` | Full `preview_order` result (TOL05) only on a successful fresh evaluation preview. Ephemeral, absent on browser calls, stored results and replay. |
| `review`, `order` | `{review_id}` or `{order}` |
| `choices` | `{offers,list?,actions?,reasons?}`, can contain actions alone |
| `cart`, `error` | `{cart}` or `{code,retryable}` |
| `text`, `done` | `{delta}` and final `{revision}` |

A saved failure can finish with done. CHECK_CART, lost lease, abort or stream failure may end without done. Reload the conversation (A05) and cart (A07), then check the review (A08) and order (A09) where relevant. Chat (A06) cannot resume from an event offset.

### Cart, review and orders

| ID and route | Request → success |
|---|---|
| A07 · POST `/api/cart/action` | `{conversation_id,client_id,action,args}` → **wrapped** Cart or `{review_id}` for preview. View alone permits omitted conversation_id. See arguments below. |
| A08 · GET `/api/reviews/:id` | `{id,snapshot,source,label,status,approved,required,expires_at,order_id}`. Source genie/personal. Label and order ID nullable. No confirmation secret. |
| A08 · POST `/api/reviews/:id/challenge` | `{stage}` (1 or 2) → `{stage_nonce}`. Replaces the prior challenge for that review. |
| A08 · POST `/api/reviews/:id/decision` | `{stage,stage_nonce,decision}` with approve or deny → `{status,approved,required,order_id?,order?}`. Final Genie grant invokes TOL06 through a new scoped credential. Personal approval returns to the original external caller for placement. |
| A09 · GET `/api/orders` | Optional `cursor` → `{orders:[{order_id,restaurant_name,status,total,placed_at}],next_cursor}`, newest 20 first. |
| A09 · POST `/api/orders/:id/action` | `{action:"track"}` or `{action:"cancel",confirmed:true}` → **wrapped** Order. |
| A10 · GET `/api/orders/:id/events` | Tracking enabled, owned order. SSE described below. |
| A11 · GET `/api/menu` | Query `restaurant_id`, optional `conversation_id` and `offset` (0–100, default 0) → **wrapped** TOL02 data plus `restrictions` string. Page size 12. Unavailable reasons requested only at offset zero. No conversation mutation. |

On the cart route (A07), `view` takes `{}`. Other actions require `expected_version`. `preview` needs only that field. Add `dish_id` for `remove`, also `quantity` for `set`, or `replacement_id` for `swap`. For `add` send `dish_id` with optional quantity (default 1) and replace_cart (default false). The browser cannot supply arbitrary filters, additional_items or a budget revision through the cart route (A07). The edit’s `client_id` becomes the MCP `request_id`. Use chat (A06) for multi-item edits.

The order events route (A10) authenticates the customer and checks the order before opening the stream. A `status` event carries `{order_id,status,cancellable,placed_at,checked_at}` with ID `<order_id>:<status>`. A matching Last-Event-ID can yield `verified{order_id,checked_at}`. Heartbeat comments carry no business state. `end{reason}` is terminal, window or unavailable. A disconnect can preempt end. [Timing and reconnect](../ARCHITECTURE.md#streams-and-simulation) differ from chat.

### Speech

| ID and route | Request → success |
|---|---|
| A12 · POST `/api/voice/transcribe` | Multipart `conversation_id, audio, duration_ms` → **wrapped** `{text,uncertain,latency_ms,draft}`. For browser recognition send JSON `{conversation_id,source:"browser"}` → **wrapped** `{draft}` only. |
| A13 · POST `/api/voice/speak` | `{conversation_id,turn_id}` for an owned complete reply → **wrapped** `{display,locale,mime,audio,latency_ms}` with base64 MP3 and en/hi summary. No arbitrary text input. |

Speech routes have 30-second limits. Feature off gives 404 on valid requests. Audio over 2 MiB or time limit gives 413, unsupported input 415 or 422, empty transcript or nothing to read 422, busy/rate limited 429, quota or unavailability 503. No provider error bodies. Observe the [voice controls and quotas](../ARCHITECTURE.md#voice).
