# Twiggy Genie

[Open the app](https://twiggy-genie-seven-xi.vercel.app) · [Architecture](ARCHITECTURE.md) · [Ordering journeys](docs/APP_FLOW.md) · [Evaluation results](docs/EVALUATION_RESULTS.md)

Ask Genie for food in English or Hinglish, compare eligible dishes and edit a shared cart from chat or an MCP client. Customers review the exact total before approving a simulated order. **No payment is collected and no food is delivered.**

## Test logins

1. Select **Create account**. Use a fresh synthetic name such as River Diner, a unique email on `example.com` and your own 8–128 character password. Signup signs you in automatically.
2. Choose Bengaluru, enter “Synthetic Test Road”, select Vegetarian and Peanuts, and set a ₹500 budget. Save and continue.
3. Try “Show me dosa”, “Add the first one”, then “Review my order”. Check the price and choose **Decline** to keep the cart without placing an order. An approval in this app creates only a simulated receipt.
4. Sign out from Profile. Returning users choose **Log in** with their own email and password. A new chat keeps the account cart.

There is no shared login. Evaluation tokens create separate simulated identities and cannot sign in to the website.

## MCP access

Use **Streamable HTTP** at `https://twiggy-genie-seven-xi.vercel.app/mcp`. Send `Authorization: Bearer <token>` on each request. The public `POST /api/eval/token` accepts a JSON profile and returns HTTP 200 with exactly `{"token":"<opaque value>"}`. Every successful request creates an isolated identity with a 24-hour bearer.

```powershell
$origin = "https://twiggy-genie-seven-xi.vercel.app"
$body = @{ diet="veg"; allergens=@("peanuts"); city="Bengaluru"; budget=500 } | ConvertTo-Json
$evaluation = Invoke-RestMethod -Method Post -Uri "$origin/api/eval/token" -ContentType "application/json" -Body $body
```

With the dependencies installed using `npm ci` from [setup](#setup), run `npx @modelcontextprotocol/inspector` from the checkout. In Inspector select Streamable HTTP, enter the endpoint, and use the private bearer field for the value of `$evaluation.token` or add a custom `Authorization` header with the value `Bearer <token>`. Keep the token out of URLs, saved configuration, chat, screenshots and shell history. Disconnect and clear the credential after use.

Choose **List Tools**. Start with `view_cart` and `{}`, then try `search_restaurants` with `{"group":"dish","filters":{"query":"dosa","max_price":300}}`. Use returned IDs and the current cart version. See [typed inputs and outputs](ARCHITECTURE.md#tool-contracts).

- **Required tools** are `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order` and `cancel_order`.
- **Cart extensions** are `update_cart_item`, `remove_from_cart` and `swap_cart_item`.
- **Evaluation consent** belongs to the test client. Inspect the preview and get a separate decision before sending `confirmation_id` to `place_order` within five minutes. Above ₹2,000 the first call returns `CONFIRM_AGAIN` without an order. After another explicit decision, send the original ID and `second_challenge`.
- **Personal access** starts in Profile → Connections. Copy the token once. Approve the preview at its `approval_url` while signed in as the owner, then finish placement from the issuing client. Revoke the token from Connections.

## Hosted evaluation

These are project scores on the organizer’s 40 sample intents. The six predeclared catalogue conflicts remain in the strict denominator. Hidden-test performance and actual billing are unknown.

| Measure | [Baseline `2d9af72`](evaluation/results/p09-live-baseline-1/report.md) | [Corrected `47253a7`](evaluation/results/p09-hosted-corrected-1/report.md) |
|---|---:|---:|
| Strict success | 23/40 (57.5%) | **34/40 (85%)** |
| Feasible success | 23/34 | 34/34 |
| Catalogue conflicts handled safely | 3/6 | 6/6 |
| Observed executed / presented violations | 0 / 0 | 0 / 0 |
| Unauthorized orders | 0 | 0 |
| Observed MCP calls, total / mean per task | 69 / 1.73 | 87 / 2.18 |
| Turn latency, median / p95 | 1,049 / 4,120 ms | 1,255 / 2,761 ms |
| Mean task latency | 1,712 ms | 1,499 ms |
| Estimated equivalent model cost, USD per run | $0.012141 | $0.012717 |

Case 23 lost an evidence read in the baseline and remains a failure. Tool totals include scripted placement and tracking. Cost uses available token counts and omits missing usage on failed calls. [Method](docs/EVALUATION.md) · [Failure analysis and timing](docs/EVALUATION_RESULTS.md#hosted-comparison) · [Frozen feasibility](evaluation/feasibility.v1.json)

A [separate hosted suite](evaluation/results/supplementary/p09-supp-hosted-corrected-1/report.md) passed 61/62 synthetic scenarios. A misspelled dish name returned no match and placed no order. Reporting commit `6427e7c` preserved the runs. The live revision verified on 27 December 2026 was `16f8d9c`. Only the login slideshow changed in `src/` after the benchmark. The scores above belong to the measured revisions.

## Feature status

| Requirement | Implemented behaviour and evidence |
|---|---|
| M1 · Identity | Email sessions, address, four diets, allergens and optional budget. [Isolation and profile tests](tests/integration/identity/) |
| M2 · Commerce | Six cities, filtered menus, preparation plus travel ETA, closed-store rejection, versioned cart, simulated delivery and early cancellation. [Data model](docs/BACKEND_SCHEMA.md) |
| M3 · MCP | Eight required tools and three extensions. Inspector 2.13.0 discovered typed schemas in legacy and modern modes. [Server](src/mcp/server.ts) |
| M4 · Genie | Multi-turn choices, quantity edits, swaps and focused clarification. [Conversation tests](tests/integration/conversation/) include HTTP MCP. Free-form wording can still miss. |
| M5 · Guardrails | Server-side diet, declared allergens, budget, untrusted descriptions, preview binding and one or two approvals. [Checkout tests](tests/integration/checkout/) |
| M6 · Evaluation | [Runner](scripts/eval.ts) covers 40 samples with independent scoring and explicit scripted consent. |
| G1 · Streaming | Chat streams tool progress and the completed answer as one text delta. [Events](docs/BACKEND_SCHEMA.md#http) |
| G2 · Memory | Eligible delivered items inform [recommendations](docs/Twiggy_Genie_Recommendation_Design.md) across Genie and personal clients. |
| G3 · Tracking | [Server-sent updates](src/server/order-events.ts) from placement to simulated delivery in 150 seconds, with refresh and polling fallback. |
| Bonuses | Roman-script Hinglish, editable speech input, spoken summaries and India-time meal suggestions. [UI and limits](docs/UI_UX_DESIGN.md). Group orders and weather are absent. |

## Setup

The hosted app needs no local setup. For a clean checkout use Git, Node.js 24 (verified with 24.19.0), npm 11.17.0 and PostgreSQL 15. Supply the organizer’s original v1 archive, a development database, a **separate** disposable test database ending in `_test`, and provider keys for live AI. The archive and credentials are excluded from Git.

```powershell
git clone https://github.com/tarun02185/twiggy-genie.git
Set-Location twiggy-genie
npm ci
Copy-Item .env.example .env.local
# Place the supplied archive in the checkout before extraction.
Expand-Archive -LiteralPath .\1797832421911-twiggy_genie_v1.zip -DestinationPath .\data
npm run data:audit
```

The audit expects the original JSON and paired CSV files under `data/twiggy_genie_v1`, with 120 restaurants, 3,000 dishes and 40 intents. Use the [template](.env.example) to configure `.env.local` privately.

- Set `DATABASE_URL` to the application connection. Use a restricted runtime role with catalogue reads and application table access. For remote PostgreSQL use TLS. Keep migration credentials in the operator shell.
- Generate two independent secrets locally. Run `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"` twice in a private terminal. Assign one result to `BETTER_AUTH_SECRET` and the other to `PREVIEW_KEY`.
- Keep the three local URLs aligned. Configure `GOOGLE_GENERATIVE_AI_API_KEY` for the default model and optionally `GROQ_API_KEY` for fallback. Set `ENABLE_VOICE=true` and `SARVAM_API_KEY` for speech. Memory, time hints, Hinglish, live tracking and voice default off locally.
- Set `DIRECT_DATABASE_URL` privately in the shell to a migration-capable direct connection to the **development** database. Apply the four checked-in migrations, import the catalogue and remove the direct connection before starting the app.

```powershell
npm run db:migrate
npm run db:seed
Remove-Item Env:DIRECT_DATABASE_URL
npm run dev
```

Open [localhost:3000](http://localhost:3000). Production uses Node 24 on Vercel in `sin1` with Neon PostgreSQL. `APP_ORIGIN` and `BETTER_AUTH_URL` use the same HTTPS origin without a trailing slash. `MCP_URL` appends `/mcp`.

## Verification

Stop the development server. Set `TEST_DATABASE_URL` privately in the shell to a direct connection for the isolated database. Check its name and destination before running these commands. Tests write disposable accounts and can change catalogue rows.

```powershell
if (([uri]$env:TEST_DATABASE_URL).AbsolutePath -notmatch '^/[a-z][a-z0-9_]*_test$') { throw "Select an isolated test database" }
$env:DIRECT_DATABASE_URL = $env:TEST_DATABASE_URL
npm run db:migrate
npm run db:seed
Remove-Item Env:DIRECT_DATABASE_URL
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install --only-shell chromium
npm run test:e2e
npm run eval:feasibility -- --check
```

The default database-backed browser suite starts a local development server on port 3100 with fixture providers and real HTTP MCP. Some tests require feature flags or live credentials. CI omits private catalogue coverage. If repeated signups return HTTP 429, wait for the next minute and rerun the affected test file alone.

For a new sample run, start the seeded development server with live providers, then run `npm run eval -- --base-url http://localhost:3000 --mode live --run-id local-live-001` in another shell. Use a fresh ID each time. See [fixture, hosted and offline reporting commands](docs/EVALUATION.md#running) for reproducible alternatives. Raw observations stay under ignored `reports/`.

## AI usage log

| Development tool | Contribution |
|---|---|
| ChatGPT | Helped plan the app and generated dish and interface illustrations. |
| Claude Code | Assisted with implementation and evaluation. |
| Codex | Reviewed contracts and checkout behaviour, fixed regressions and prepared documentation. |

The AI-generated illustrations were processed into [optimized WebP assets](public/art/). The [dish mapping](src/lib/dish-art.ts) matches catalogue items to illustrations by dish name.

**Runtime providers.** The [model adapter](src/ai/providers.ts) defaults to Google Gemini 3.5 Flash-Lite with Groq GPT-OSS 120B as fallback. Sarvam provides speech recognition and synthesis. The model proposes an interpretation. Backend code validates actions and enforces ownership and ordering rules. Customers approve purchases. Evaluation clients supply simulated consent.

## Data and third-party credits

The hackathon organizers supplied the **Twiggy Genie v1 dataset** and 40 sample evaluation intents. The original archive and extracted data files are excluded from Git. See [setup](#setup) for local use.

See [Third-party notices](THIRD_PARTY_NOTICES.md) for the shadcn/ui MIT license. Font licenses accompany [Fraunces](public/fonts/OFL-Fraunces.txt) and [Geist](public/fonts/OFL-Geist.txt).
