import { randomBytes } from "node:crypto";
import { defineConfig } from "@playwright/test";
import { testDatabaseUrl } from "./tests/integration/database";

const baseURL = "http://127.0.0.1:3100";
const discoveryFixture = Boolean(testDatabaseUrl && process.env.TWIGGY_LIVE_BROWSER !== "1");

export default defineConfig({
  testDir: "tests/e2e",
  workers: 1,
  use: { baseURL, browserName: "chromium" },
  webServer: {
    command: `npm run ${discoveryFixture ? "dev" : "start"} -- --hostname 127.0.0.1 --port 3100`,
    url: baseURL,
    env: testDatabaseUrl ? {
      DATABASE_URL: testDatabaseUrl,
      APP_ORIGIN: baseURL,
      BETTER_AUTH_URL: baseURL,
      MCP_URL: `${baseURL}/mcp`,
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      PREVIEW_KEY: randomBytes(32).toString("base64"),
      ...(discoveryFixture ? {
        TWIGGY_E2E_FIXTURE: "1",
        LLM_PROVIDER: "fixture",
        LLM_MODEL: "fixture-discovery",
        LLM_FALLBACK_PROVIDER: "",
        // Recommendation features stay off unless a browser run opts in (P07.6 spec).
        ENABLE_MEMORY: process.env.ENABLE_MEMORY ?? "",
        ENABLE_TIME_HINTS: process.env.ENABLE_TIME_HINTS ?? "",
        TWIGGY_TEST_CLOCK: process.env.TWIGGY_TEST_CLOCK ?? "",
        // Approved bonus B1 (P07.7): Hinglish stays off unless a browser run opts in.
        ENABLE_HINGLISH: process.env.ENABLE_HINGLISH ?? "",
        // Approved bonus G3 (P07.8): live tracking streams stay off unless a browser run opts in.
        ENABLE_TRACKING_STREAM: process.env.ENABLE_TRACKING_STREAM ?? "",
        // Approved bonus B2 (P07.9): voice stays off unless a browser run opts in; browser runs
        // use the local speech fixture and never spend Sarvam credits.
        ENABLE_VOICE: process.env.ENABLE_VOICE ?? "",
        VOICE_PROVIDER: "fixture",
      } : {}),
    } : { DATABASE_URL: "", DIRECT_DATABASE_URL: "" },
  },
});
