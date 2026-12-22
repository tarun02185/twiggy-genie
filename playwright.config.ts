import { randomBytes } from "node:crypto";
import { defineConfig } from "@playwright/test";
import { testDatabaseUrl } from "./tests/integration/database";

const baseURL = "http://127.0.0.1:3100";

export default defineConfig({
  testDir: "tests/e2e",
  use: { baseURL, browserName: "chromium" },
  webServer: {
    command: "npm run start -- --hostname 127.0.0.1 --port 3100",
    url: baseURL,
    env: testDatabaseUrl ? {
      DATABASE_URL: testDatabaseUrl,
      APP_ORIGIN: baseURL,
      BETTER_AUTH_URL: baseURL,
      MCP_URL: `${baseURL}/mcp`,
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    } : { DATABASE_URL: "", DIRECT_DATABASE_URL: "" },
  },
});
