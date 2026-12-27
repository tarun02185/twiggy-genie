# Twiggy Genie

Twiggy Genie is a simulated food-ordering assistant for the web and external MCP clients. Customers review the exact order before approving placement. [Open the hosted application](https://twiggy-genie-seven-xi.vercel.app).

## Local setup

Use Node.js 24 LTS and npm 11.17.0. The lockfile pins the approved stack, including Next.js 16.5.3, React 19.3.1, Tailwind CSS 4.3.5, MCP server and client 2.6.0, Zod 4.6.7, AI SDK 7.1.18 with Groq 4.0.101, Better Auth 1.7.31, Drizzle ORM 0.45.4, and node-postgres 8.23.1.

```powershell
npm ci
Copy-Item .env.example .env.local
npm run dev
```

Open [localhost:3000](http://localhost:3000). With a configured database, guests can sign up, log in, and complete a profile. The bootstrap shell can also run without credentials. Fill in `.env.local` privately. Use separate Neon databases for development, integration tests, and production. The runtime uses `DATABASE_URL`, a pooled connection with a restricted database role. Run migrations and import from a trusted shell with `DIRECT_DATABASE_URL` and a separate database role. Keep the migration connection out of the Vercel runtime environment.

### Prepare the local dataset

Place the organizer-supplied archive at the project root. Extract it with PowerShell so `DATA_DIR` points to `data/twiggy_genie_v1`.

```powershell
Expand-Archive -LiteralPath .\1797832421911-twiggy_genie_v1.zip -DestinationPath .\data
```

The JSON is the canonical input and the paired CSV files provide a cross-check. Keep the archive and extracted records local. With the direct connection configured, audit the supplied files, apply the schema, and import the catalogue.

```powershell
npm run data:audit
npm run db:migrate
npm run db:seed
```

The audit checks the three original JSON hashes and compares the normalized restaurant and dish CSV rows with the canonical records. The seed upserts by the organizer IDs in one transaction and checks the saved catalogue checksum before committing. Rerunning it with the same version preserves the checksum and user tables.

## Verification

```powershell
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

The browser check starts the production build locally and checks mobile and desktop widths. The fixture tests run when the supplied dataset is in the default directory or when `DATA_DIR` is set in the shell.

To also run the identity integration and browser journey checks, set `TEST_DATABASE_URL` in the shell to a separate PostgreSQL database whose name ends in `_test`. Apply the migrations to that database first.

```powershell
$env:DIRECT_DATABASE_URL = $env:TEST_DATABASE_URL
npm run db:migrate
npm test -- tests/integration/identity
npm run build
npm run test:e2e
```

The identity tests create disposable accounts and evaluation profiles in that test database. Local catalogue verification additionally runs the documented audit and seed twice using the supplied dataset.

## Discovery and Genie chat

With the catalogue seeded and `GROQ_API_KEY` set privately in `.env.local`, sign in, complete a profile, and open Genie. Genie streams a tool trace, verified catalogue matches, and the current cart. Conversations can be reopened after reload. Discovery uses the same authenticated MCP endpoint for Genie and external clients.

Use a fresh evaluation bearer for an external discovery session. A successful request to `POST /api/eval/token` returns exactly one `token`. Set it as the Bearer authorization header in MCP Inspector and connect over Streamable HTTP to the configured `/mcp` URL.

```powershell
$env:BASE_URL = "http://localhost:3000"
$body = @{diet="veg"; allergens=@("peanuts"); city="Bengaluru"; budget=500} | ConvertTo-Json
$evaluation = Invoke-RestMethod -Method Post -Uri "$env:BASE_URL/api/eval/token" -ContentType "application/json" -Body $body
npm run smoke -- --phase discovery --base-url $env:BASE_URL
```

P03 exposes `search_restaurants`, `get_menu`, and `view_cart` for discovery. The smoke verifies the legacy and modern protocol modes with the pinned MCP 2.6.0 SDK. The CI browser test uses a deterministic model fixture alongside real PostgreSQL and the HTTP MCP transport. With the organizer catalogue loaded into the isolated test database, set `TWIGGY_LIVE_BROWSER=1` to run that browser check with the configured Groq model.

## Evaluation

**34/40 strict (85%)** on the hosted release `47253a7`, up from **23/40** on `2d9af72`. The release passed **34/34** feasible cases and safely handled **6/6** predeclared catalogue conflicts. No executed or presented constraint violations or unauthorized orders were observed. These are project scores on organizer-supplied sample intents. Hidden-test results are unknown.

A [separate hosted run](evaluation/results/supplementary/p09-supp-hosted-corrected-1/report.md) passed 61/62 synthetic scenarios. The only miss was a misspelled dish name (MT11).

Each case uses a fresh evaluation identity and conversation over public HTTP. Genie calls the official MCP client. The independent scorer checks the observations against catalogue facts and the [frozen feasibility record](evaluation/feasibility.v1.json). See the [hosted comparison](docs/EVALUATION_RESULTS.md#p101-hosted-comparison), [methodology](docs/EVALUATION.md) and [release record](docs/P10_PROGRESS.md).

Use the original dataset and a running server. For a hosted run, verify the deployed commit against the alias first and use new run IDs. The following example targets the P10.1 deployment.

```powershell
npm run eval:feasibility -- --check
$origin = "https://twiggy-genie-seven-xi.vercel.app"
$deployedSha = "47253a7337e4855aabed97eb8a9194093d66caed"
npm run eval -- --base-url $origin --mode live --run-id my-live-run --implementation-revision $deployedSha --predecessor p09-hosted-corrected-1
npm run eval:supplementary -- --base-url $origin --mode live --run-id my-supplementary-run --implementation-revision $deployedSha
npm run eval -- --run-id my-live-run --report-only --export
npm run eval:supplementary -- --run-id my-supplementary-run --report-only --export
```

Raw observations stay local under `reports/p09/`. The last two commands generate [sanitized evidence](evaluation/results/) offline. The [local-live final](evaluation/results/p09-local-live-final-1/report.md) and synthetic scenarios are reported separately from the hosted sample score.

## Deployment

Use the Next.js preset and Node.js 24.x on Vercel. Set `APP_ORIGIN` and `BETTER_AUTH_URL` to the stable HTTPS origin without a trailing slash. Set `MCP_URL` to that origin followed by `/mcp`. A Vercel production build validates these three values. `vercel.json` pins functions to `sin1`, next to the Neon `aws-ap-southeast-1` database; keep the function and database regions together, since each MCP tool call makes several database round trips. The deployed shell should respond on the stable URL without an interstitial login page.

## Specifications

- [Product requirements](docs/PRD.md) and [technical contracts](docs/TRD.md)
- [Application journeys](docs/APP_FLOW.md) and [interaction design](docs/UI_UX_DESIGN.md)
- [Database schema](docs/BACKEND_SCHEMA.md) and [implementation plan](docs/IMPLEMENTATION_PLAN.md)

The scaffold CLI is `create-next-app@16.5.3`. The UI primitives came from `shadcn@4.24.1`, and the auth schema came from `auth@1.7.31` to match the runtime. The checked-in auth schema uses timezone-aware timestamps and a unique provider/account pair. Use the checked-in lockfile for local, CI, and Vercel installs.
