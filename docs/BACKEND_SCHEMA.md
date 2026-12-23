# Twiggy Genie | Database and authorization

**05 / 06 · PostgreSQL implementation contract**  
[Technical contracts](TRD.md) · [Product](PRD.md) · [Journeys](APP_FLOW.md) · [Build and tests](IMPLEMENTATION_PLAN.md)

Use Neon PostgreSQL, Drizzle migrations and `node-postgres` interactive transactions. Store durable state in PostgreSQL even for the first deployed slice. No anonymous database API, shared service principal exposed to clients, session affinity or long-running job is needed.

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
    PROFILES ||--o{ RECEIPTS : deduplicates
```

The optional browser association supports evaluation profiles with no login. A browser user may temporarily lack a profile during onboarding. Verification and rate counters are standalone. Simulator events are derived from order timestamps. No webhook, address book, inventory feed, embeddings or asset store is in scope.

## DDL conventions

Each line below is a column specification, grouped for implementation in `src/db/schema/*.ts`. Use PostgreSQL types. All fields are NOT NULL with no default unless `?` (nullable, default NULL) or `=` (explicit default) appears. `id uuid PK=uuid` means `gen_random_uuid()`. `ts` means timestamptz, `now` means now(). `owner` expands to `owner_id uuid REFERENCES profiles(id) ON DELETE CASCADE`. `U` is unique. Use database checks for enums and numeric ranges. App validators impose the narrower product bounds. All foreign keys restrict deletion unless noted. Write timestamps explicitly on updates. Never use floating point for money.

### Identity

Generate Better Auth tables with the installed [generator](https://better-auth.com/docs/installation) and [Drizzle adapter](https://better-auth.com/docs/adapters/drizzle). Map the [standard auth fields](https://better-auth.com/docs/concepts/database) as shown. Auth IDs and required dates may be supplied by the library. Keep the generated schema authoritative for the locked version, review any difference before migrating. Quote reserved SQL identifiers.

```text
user
  id text PK, name text, email text U, emailVerified boolean=false,
  image text?, createdAt ts=now, updatedAt ts=now
session
  id text PK, userId text FK user.id cascade, token text U, expiresAt ts,
  ipAddress text?, userAgent text?, createdAt ts=now, updatedAt ts=now
account
  id text PK, userId text FK user.id cascade, accountId text, providerId text,
  accessToken text?, refreshToken text?, idToken text?, scope text?, password text?,
  accessTokenExpiresAt ts?, refreshTokenExpiresAt ts?, createdAt ts=now, updatedAt ts=now
  U(providerId,accountId)
verification
  id text PK, identifier text, value text, expiresAt ts, createdAt ts=now, updatedAt ts=now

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

- Profile kind is `web` iff auth_user_id is present and `eval` otherwise. Require a trimmed 1–240 character address for web in the application. City must be a seeded value. Latitude/longitude must be both null or both present, ranges ±90/±180. Save nulls when using the fallback. City change without a new point resets coordinates. Budget null or nonnegative, whole INR ×100. Restrict external money inputs to ₹10,000,000 or less and reject overflow. Revision ≥0.
- Diet is exactly `veg, jain, eggetarian, nonveg`. The same allergen check on profile and dish arrays enforces subset of `{peanut,tree_nut,dairy,egg,gluten,soy,shellfish}` and no null element. Sort and deduplicate in the app. See [canonical policy](TRD.md#policy).
- Credential kind is `genie, personal, eval`. Scope is `standard` for normal Genie delegation, `place` for a Genie checkout controller, `personal` or `eval` for matching external kinds. Only place scope has review_id, checked against the bound owner, thread, session and approved preview. Add (owner_id,review_id) FK to previews(owner_id,id) after previews exist. Require an approved, unexpired Genie preview before minting place scope. Permit only discovery and TOL06 on that specific review with this scope. Reject placement on standard scope. Personal and eval use their respective checkout gates. Require session_id iff genie. Conversation reference optional only for genie, null otherwise. Add composite FK `(owner_id,conversation_id) → conversations(owner_id,id)` on creation of that table. Require 32-byte digest, expiry after issuance, hits >0. Validate profile kind, session owner and conversation owner before granting. A personal label is 1–40 printable characters.
- Index session.userId, account.userId, verification.identifier, credentials(owner_id,kind), credentials.expires_at and rate_windows.minute for revocation, lookup and cleanup. Use atomic upsert for rate counters keyed by route and hashed trusted proxy IP or principal. No untrusted forwarded IP. Do not return auth tokens through general profile reads.
- Better Auth owns password hashing, session expiry and invalidation. Enable email/password only. Use database-backed sessions with immediate validation, no stale cookie cache at approval. HttpOnly secure cookies on HTTPS. Disable auth routes for eval identities. Validate origin and session on every browser write. No token in URL, localStorage or analytics.
- Use separate migration and runtime database roles. Revoke public schema writes, disallow direct client DB access. Require a verified principal in all private repository constructors. Every SELECT, UPDATE and DELETE includes owner_id or the verified profile ID. Joins include ownership. No mutable global “current user”. Restrict raw SQL to scoped repositories with parameters. This is backend-enforced tenancy, not an assumed RLS policy. Check another user’s known resource ID returns 404. A supplied `owner_id` is an invalid field.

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

Require restaurant IDs `^R[0-9]{3}$`, dish IDs `^D[0-9]{4}$`, ratings 0–5, coordinates as above, price band 1–4, veg_type in `veg, egg, nonveg`, Jain-friendly implies veg, spice 0–5, prep 1–240 minutes, all prices positive and divisible by 100. Version ≥0, quantity 1–50. The nullable cap_thread_id tracks the conversation that set a cart-specific total limit. Add a composite FK (owner_id,cap_thread_id) to conversations(owner_id,id) after that table exists. On an external cap or a cap contributed by two different threads clear the pointer and prohibit loosening. On empty basket reset it. For a validated TOL09 limit revision, read the matching pending option while checking the locked cart version. Only that thread’s explicit decision may revise it. Both JSON constraint columns must be objects matching the [Filters](TRD.md#shared-types) subset in application validation. An empty cart has null restaurant_id and no lines. Enforce that correspondence in the cart transaction. Delete old lines before switching restaurants.

Index `restaurants(city,is_open,cuisine,rating DESC)` and `dishes(restaurant_id,price_paise)` for scoped candidates. Existing composite unique indexes cover cart lookups. Index receipts.created_at for retention. At 500 offers per city defer GIN and fuzzy search until measured. Keep duplicate names. Parameterize every query, including LIKE escaping.

### Conversation

```text
conversations
  id uuid PK=uuid, owner, title text, revision int=0, state jsonb,
  created_at ts=now, updated_at ts=now, U(owner_id,id)
turns
  id uuid PK=uuid, owner_id uuid, conversation_id uuid, client_id uuid,
  base_revision int, input_digest bytea, user_text text, status text,
  plan jsonb?, assistant_text text?, result jsonb?, tool_summary jsonb='[]',
  usage jsonb='{}', lease_until ts?, created_at ts=now, finished_at ts?,
  FK(owner_id,conversation_id) conversations(owner_id,id) cascade,
  U(owner_id,conversation_id,client_id)
```

Nonnegative revisions. Status is `running, complete, failed, interrupted`. Add partial unique index on (owner_id,conversation_id) where status='running'. Index conversations(owner_id,updated_at DESC) and turns(owner_id,conversation_id,created_at,id). Validate state on both read and write. An illustrative persisted state after a successful selection follows.

```json
{
  "schemaVersion":1,
  "profileRevision":2,
  "cartVersion":1,
  "hard":{"diet":"veg","avoid":["peanut"],"max_total":299,"max_eta":30},
  "soft":{"spice":"hot"},
  "choices":["D2114","D1815"],
  "focus":"D2114",
  "pending":null,
  "reviewId":null,
  "lastOrderId":null,
  "locale":"en",
  "list":{"kind":"recommendations","title":"Recommendations","next_offset":10,"matching":34,
    "request":{"prefer":{"min_spice":4}},
    "items":[{"id":"D2114","name":"Mysore Masala Dosa (Regular)","restaurant_id":"R085","restaurant":"Sweet Corner 85",
      "price":272,"spice":4,"rating":4.7,"eta":19}]},
  "previousList":null,
  "replace":null,
  "budgetOrigin":"message",
  "caution":null,
  "topic":"list"
}
```

P07.5 added `list`, `previousList`, `replace` and `budgetOrigin` as optional fields with null defaults, so older rows parse unchanged and no migration is needed. `list` is the most recently displayed numbered list (`recommendations`, `menu` or `replacements`, at most 60 compact items) with the request needed to fetch its next page or show it again. Hard limits are re-applied from `hard` at use time, so a stored request can never widen them. `previousList` supports “go back”. `replace` names the cart line being replaced and its quantity. `budgetOrigin` records whether `hard.max_total` came from a message or an explicit revision. A cart change from another thread keeps recommendation and menu lists but drops focus, pending decisions, replacement mode and replacement lists. A profile change clears all lists. The final P07.5 review added, with the same null defaults: `caution` `{avoid:Allergen[],question}` for an allergy mentioned but not resolved (it survives cart and profile changes, is applied to reads only, and gates cart writes and preview of a dish that declares it with CLARIFICATION_REQUIRED); `topic` (`list` or `cart`, whichever the customer touched last, set by every cart write including card buttons) to anchor relative requests; `list.request.group` so “show more” continues dish- or restaurant-level search; and `extra` lines on a pending restaurant switch and on a budget follow-up so a multi-dish add is approved and completed as one change.

Initialize with empty hard/soft maps, current versions, empty choices and nullable fields null. Pending is null or `{id,kind,options,baseCartVersion,expiresAt}` with a fresh UUID id. Kinds are clarify, switch, revise_limit, cancel and restriction. Options hold validated IDs, quantity or a single revised numerical cap. A `revise_limit` created by a budget refusal also stores the refused action (`then`: add, set or swap with dish, quantity and name) and the proposed amount; `amount:null` removes the limit. Expire at five minutes or version mismatch. Locale en or hi-Latn. Bound choices to 60, mirroring `list.items`. Page state lives in `list.next_offset`; show more appends to the same list and continues its numbering. Never store authorization secrets, hidden reasoning or raw tool outputs in state. Generate a short local title, avoid PII. Store sanitized text and summary only. Profile and cart remain authoritative.

1. On A06, verify owner, size ≤2,000 characters and exact client UUID. Lock the conversation briefly. Check the existing request before revision comparison. Same ID and digest returns cached completion or running status. Conflicting reuse returns 409. A stale revision returns 409 with current revision. Insert a running turn with a 45-second lease, commit, then do network work. One running turn per thread.
2. On each worker load, derive context from structured state, last six complete turns and owner-scoped profile/cart. If cart or profile changed, discard invalid focus, stale pending approvals and obsolete recommendations. Retain stricter chat constraints. Unknown schema versions block writes until migrated. Never reconstruct consent from text history.
3. Persist the validated action plan and operation keys before any mutation. An edit plan may carry `revision:{max_total?,max_price?}` (number or null) for an explicit customer budget revision; the cart write accepts it only from the running, leased Genie turn whose ID equals the request ID. Genie makes at most one cart write per turn and uses the turn ID as its operation key; a multi-dish add is one atomic `add_to_cart` with `additional_items`, so recovery reconciles exactly one receipt. Reuse it for the matching MCP receipt only. Do not put a database lock around HTTP. Business writes compare expected cart version. Use a separate review reference for a preview.
4. Finalize with a short transaction locking the thread and running turn. Update state and increment revision only if the same lease and base revision still hold. Persist answer, status, safe tool name/outcome/timing and usage, clear lease, then send done. A stale worker must abandon its output. On failed/interrupted turn invalidate uncertain pending state and increment revision once.
5. After disconnect, A05 returns saved state and the latest running/finished turn. Do not restart a turn whose lease is active. On expiry mark interrupted under lock, reconcile the persisted action key against receipts, cart version, open preview and orders. Rehydrate a committed edit or receipt, never automatically re-place. If uncertain, show the authoritative cart or history and ask. A new authenticated session may read old threads but must re-preview Genie checkout. Separate threads share one cart, never their unresolved references.

### Previews and orders

```text
previews
  id uuid PK=uuid, owner, token_digest bytea U, encrypted_token bytea?,
  mode text, binding text, conversation_id uuid?, cart_version int, profile_revision int,
  snapshot jsonb, required smallint, approved smallint=0, stage_digest bytea?,
  stage_session text?, status text='open', created_at ts=now, expires_at ts,
  consumed_at ts?, U(owner_id,id),
  FK(owner_id,conversation_id) conversations(owner_id,id)
orders
  id uuid PK=uuid, owner, preview_id uuid U, restaurant_id text FK restaurants.id,
  restaurant_name text, address_snapshot jsonb, total_paise bigint,
  eta_minutes int, placed_at ts=now, cancelled_at ts?, U(owner_id,id),
  FK(owner_id,preview_id) previews(owner_id,id)
order_items
  owner_id uuid, order_id uuid, dish_id text FK dishes.id, name text,
  unit_paise bigint, quantity smallint, metadata jsonb, PK(order_id,dish_id),
  FK(owner_id,order_id) orders(owner_id,id) cascade
```

- Preview mode follows credential kind. Binding is a server-generated stable identifier for session + conversation for Genie or exact credential ID for personal/eval. Use session row ID, never cookie token. Require thread for Genie preview. Reference only a public random review ID in the UI. Store confirmation digest for lookup. Only Genie needs the recoverable copy, sealed using a standard authenticated encryption library with PREVIEW_KEY, random nonce and owner/review binding. Erase encrypted value on closing. Personal and eval copies are returned once to the originating bearer. Lost values require re-preview.
- Status `open, denied, stale, expired, consumed`. Required 1 or 2, approved between 0 and required. Expiry = creation + 5 minutes. consumed_at set iff consumed. Stage digest is a one-time nonce hash. For browser approvals bind to the active owner session and stage. For evaluation high totals use the challenge digest. Explicitly clear on use. Add unique partial index (owner_id,binding) where status='open', and lookup indexes (owner_id,status) and expires_at.
- Freeze restaurant ID/name, sorted lines, quantities, price, prep, declared allergens, veg flags, spice, hard constraints, total, ETA, destination and profile/cart versions. Validate snapshot with Zod. For immutable order_items.metadata retain menu facts and recorded restrictions needed for explanation. Require quantity 1–50, unit and total positive whole INR in paise, ETA positive, cancelled_at ≥ placed_at. Compute total from lines under lock. Never accept a client-submitted amount.
- Index orders(owner_id,placed_at DESC,id). Grant no runtime UPDATE on order_items or monetary history. Allow only cancellation timestamp updates on orders. No status column that can drift. Generate status and the event timeline from [simulator offsets](TRD.md#streams-and-simulation) at read time. There is no payment table.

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

1. Generate auth migration. Create profiles and catalogue, carts, conversations, credentials, turns, previews, orders, receipts, rate windows and all constraints in dependency order. Test migration on an empty database. Check file checksums before import. A different dataset version needs a reviewed manifest, never silently overwrite the official fixtures.
2. Copy restaurant fields by name. Treat description as untrusted text. Preserve both hour ranges including overnight. Never execute or send descriptions to the model. Keep `is_open` boolean authoritative. Validate 111 open and nine closed. Bands observed 1–3, documented domain 1–4. No hardcoded list of safe restaurants.
3. Map dishes by name except `price → price_paise` ×100. Preserve names, IDs and parent. CSV blank allergens represent `[]` in the paired JSON, otherwise split on semicolons. Parse true/false explicitly. Reject missing values, ambiguous enums and malformed rows before committing. Expect 2,032 veg, 193 egg, 775 nonveg, 768 Jain-friendly, 875 empty allergen arrays and 430 spice-zero records. Prices ₹92–706, preparation 10–30 minutes. No per-dish stock field. Do not “correct” the 0 values to 1.
4. Upsert restaurants then dishes by ID in one transaction. Never truncate user tables. Run again and compare deterministic sorted checksums and counts. If a later approved catalogue change affects a basket, require new review. Intents belong to the evaluation harness only. They must never enter retrieval or training prompts.
5. Real row example, D0001 belongs to R001, vegetarian Mysore Masala Dosa, ₹343, spice 4, 10 minutes, rating 4.1, Jain flag false, allergens empty. Store 34300 paise. An illustrative ₹300 cap excludes it. A scoped candidate query follows, with remaining policy checks in the commerce layer.

```sql
SELECT d.id, d.price_paise, d.prep_minutes, r.lat, r.lng
FROM restaurants r JOIN dishes d ON d.restaurant_id = r.id
WHERE r.city = $1 AND r.is_open AND d.price_paise <= $2
  AND d.veg_type = ANY($3::text[])
  AND NOT (d.allergens && $4::text[])
  AND (NOT $5::boolean OR d.jain_friendly)
ORDER BY r.id, d.id
```


## Transactions

Use parameterized PostgreSQL READ COMMITTED with explicit locks. Acquire in one order for operations needing multiple records. Lock profile, relevant credential/session, cart, affected menu rows in ID order, then preview and order as applicable. Keep conversation claims/finalization separate. Re-read predicates while locked. Sample database clock after lock acquisition for expiry and cancellation. Retry serialization/deadlock failure once with the original idempotency key only when known rolled back.

| Write | Atomic steps | On race or invalid request |
|---|---|---|
| Profile save | Upsert own profile and ensure one cart. Require prior revision on edit. Increment profile revision, revalidate cart, mark open previews stale. | Keep incompatible lines visible with blocked reasons until repaired. |
| Cart edit | Under owner lock check receipt first. Match operation and normalized input digest. Compare version, validate candidate including every retained line. Update parent and lines, bump version once, invalidate open previews, persist safe receipt. | Same key and digest returns original response. Different input is KEY_REUSE. Client ignores older versions. Failed swap rolls back. |
| Price refresh | Compare stored unit price to current dish. Refresh affected line prices and bump version once in a separate committed cart refresh. | Refuse previous checkout. Show change and require a new preview. Do not roll back invalidation by throwing inside the update. |
| Preview | Recheck policy and stock signal, freeze snapshot and versions, supersede previous bound preview, persist challenge metadata. | Expired open rows are closed under lock. Repeated previews never approve. |
| A08 stage | Validate owner, session, binding, fresh snapshot and stage. Compare nonce digest, clear nonce, increment once or deny. Return the next stage number if needed. Its nonce requires a new challenge POST. | A repeated stage cannot count twice. GET review is read-only. Issue nonce only via protected POST. |
| Placement | Check bound digest, live principal, expiry, status, versions, full recalculation and mode-specific [approval](TRD.md#checkout). Insert order + lines, mark consumed, clear secret, clear cart, increment version, stale other previews. | High-value evaluation stage one commits only a challenge. Unique preview FK and row lock prevent duplicate orders. On replay return owner-scoped existing ID. |
| Cancel | Lock owned order. Recompute current status. If eligible set cancelled_at once. | Idempotently return CANCELLED or refuse late cancellation. |
| Revoke | Mark credential revoked, invalidate bound open personal previews. For logout invalidate delegated credentials and Genie reviews for session. | Check revocation again inside placement. Do not approve via a dead session. |

### Retention and data minimization

Use TLS for database connections and host-managed encrypted storage where available. Keep secrets in local ignored env files and deployment environment only. Use separate keys for auth and preview recovery. Restrict database access, redact structured logs, never persist provider chain of thought. Store only necessary address, profile and user-visible conversation content. Disclose that chat text may be sent to the selected provider. Avoid sending account identifiers and street address. Remove secrets from text and telemetry before forwarding.

Proposed daily maintenance command `npm run db:cleanup` deletes old rate windows (>1 day), cart receipts (>48 h), expired delegated credentials, and test profiles older than 48 h in dependency order. Erase closed preview secrets immediately. Expire open previews lazily by time on reads and writes, even without cleanup. Retain web chat up to 30 days, prune finished turns and clear inactive state, preserve minimal referenced thread IDs for order linkage. Retain demo order snapshots until project teardown. Maintenance is operator-run from a trusted shell, never a public cleanup endpoint. Limit retries to receipt retention. No webhooks or file uploads.

## HTTP

These are the browser-facing REST and streaming contracts. All paths below start at the app origin. JSON request → successful output unless marked otherwise. IDs in paths are UUIDs except Better Auth internals. Use the [TRD](TRD.md#identity-and-http) for errors and authorization. Sign-in and signup delegate to the installed library, which manages its own response envelope. All commerce methods exposed to assistants are [TOL01–11](TRD.md#tool-contracts), with no duplicate public placement endpoint.

| ID | Method and route | Input → output and guard |
|---|---|---|
| A01 | POST `/api/auth/sign-up/email`, `/api/auth/sign-in/email`, `/api/auth/sign-out`, GET `/api/auth/get-session` | Signup {name,email,password}, signin {email,password}, signout empty. Use native Better Auth automatic signin on registration. Forward the HttpOnly session cookie and return only the minimal user in mutation JSON. The browser checks the session before onboarding. A duplicate signup issues no session and returns a generic error. |
| A02 | GET, PUT `/api/profile` | Session. GET returns own Profile or onboarding-required. PUT {city,address,diet,allergens,budget?,lat?,lng?,revision?} → Profile including revision. Full replacement, null budget clears. |
| A03 | GET, POST `/api/tokens`, DELETE `/api/tokens/:id` | Session. List personal {id,label,expires_at,revoked} only. POST {label} → {id,token,expires_at} once. DELETE → {revoked:true}. |
| A04 | POST `/api/eval/token` | Exact public [contract](TRD.md#a04--official-evaluation-endpoint). No user selection. |
| A05 | GET, POST `/api/conversations`, GET `/api/conversations/:id` | Session or test bearer. POST {} → {id,revision}. List latest 20 with cursor. Detail → {id,revision,state,turns,next_cursor,evidence?}. Return safe states and 20 recent turns, never plan or secrets. Only the authenticated evaluation owner receives evidence. |
| A06 | POST `/api/chat` | Session or test bearer. {conversation_id,client_id,revision,text,review_id?,stage_nonce?,selection?} → SSE. Only a trusted session can submit a Genie approval. Eval chat uses its original bearer, never a browser grant. |
| A07 | POST `/api/cart/action` | Session. {conversation_id,client_id,action,args} → Cart or safe review reference. Only view, add, set, remove, swap, preview. Map to TOL04,03,09,10,11,05 with active constraints. Require expected_version for browser edits and preview. Allow only a server-recorded switch after explicit acceptance. |
| A08 | GET `/api/reviews/:id`, POST `/api/reviews/:id/challenge`, POST `/api/reviews/:id/decision` | Session. GET → sanitized snapshot, source, status, approved, required, expires_at and order_id when consumed. Challenge {stage} → {stage_nonce} for current stage, invalidates previous nonce. Decision {stage,stage_nonce,decision} with approve or deny → {status,approved,required,order?}. For Genie only, invoke TOL06 with placement scope after the final committed grant. If placement response is lost, load GET and reconcile by order_id. |
| A09 | GET `/api/orders`, POST `/api/orders/:id/action` | Session. List latest 20 owned summaries with cursor. {action:"track"} or {action:"cancel",confirmed:true} after user dialog → Order via TOL07/08. |
| A10 | GET `/api/orders/:id/events` | Session, G3 enabled. SSE event id order ID + state, payload {order_id,status,cancellable}. Stop on terminal. |

**A05 evidence** is `{order_count:int,cart_version:int,last_order_id:UUID|null,turn_usage:Usage,tool_count:int}` for the fresh evaluation principal. Aggregate tool attempts and usage for the requested owned thread. Count direct harness calls separately. Usage contains model-level input/output token counts, provider and latency in milliseconds. The harness calculates cost offline.

**A06 selections** are optional `{kind:"menu"|"more"|"choice"|"switch"|"revise_limit"|"cancel",ref:string}` attached to a user-visible text action. Validate the reference against the current thread’s saved offer, page or pending options. Recompute pagination server-side. These actions never authorize placement. A06 typed yes with a stage nonce uses exactly A08 decision logic. A07 maps client_id to the cart request key and persists focus and reviewId with the same turn protocol as A06 for mutations. A view returns cart state without adding a chat turn.

For A06 evaluation runs, emit TOL05 data only to the authenticated test harness via a dedicated `eval_review` event. TOL06 returns any second challenge directly to the harness. The harness uses the same MCP endpoint and test bearer to submit the separately scripted approval step. Never place these fields in chat content, saved transcripts or browser analytics. A07 and A08 remain session-only. Validate all incoming UUIDs and ownership before returning any record.

**Illustrative A02 PUT** with optional coordinates omitted. GET and PUT success return these fields with the current revision.

```json
{"city":"Pune","address":"Demo address","diet":"jain","allergens":["gluten"],"budget":500,"revision":0}
```

**Illustrative A06 request and abbreviated event stream**

```json
{"conversation_id":"52113dcd-d2af-4603-a755-55a011099d68","client_id":"7c3209bb-f06d-43b1-b946-483ed452a364","revision":3,"text":"Make it two"}
```

```text
event: tool
data: {"name":"view_cart","phase":"end","elapsed_ms":72}

event: text
data: {"delta":"Two would cost ₹544. Would you like to keep one?"}

event: done
data: {"revision":4}
```

These examples are illustrative only. Timing is not a benchmark. Verification gates [T02 through T12](IMPLEMENTATION_PLAN.md#verification) exercise the ownership, transaction and recovery guarantees.

