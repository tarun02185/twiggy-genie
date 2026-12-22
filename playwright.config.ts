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
      } : {}),
    } : { DATABASE_URL: "", DIRECT_DATABASE_URL: "" },
  },
});
