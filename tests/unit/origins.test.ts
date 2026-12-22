import { describe, expect, it } from "vitest";
import { validateProductionOrigins } from "../../src/server/origins";

const example = {
  APP_ORIGIN: "https://twiggy-genie.vercel.app",
  BETTER_AUTH_URL: "https://twiggy-genie.vercel.app",
  MCP_URL: "https://twiggy-genie.vercel.app/mcp",
};

describe("production origins", () => {
  it("accepts one HTTPS origin and its MCP endpoint", () => {
    expect(() => validateProductionOrigins(example)).not.toThrow();
  });

  it.each([
    ["APP_ORIGIN", undefined],
    ["APP_ORIGIN", "http://localhost:3000"],
    ["APP_ORIGIN", "https://twiggy-genie.vercel.app/path"],
    ["APP_ORIGIN", "https://twiggy-genie.vercel.app/"],
    ["APP_ORIGIN", "https://localhost"],
    ["APP_ORIGIN", "https://127.0.0.1"],
    ["APP_ORIGIN", "https://[::1]"],
    ["APP_ORIGIN", "https://example.com"],
    ["BETTER_AUTH_URL", "https://other.example.com"],
    ["MCP_URL", "https://twiggy-genie.vercel.app/api/mcp"],
    ["MCP_URL", "https://twiggy-genie.vercel.app/mcp?extra=true"],
    ["MCP_URL", "https://twiggy-genie.vercel.app/mcp#fragment"],
    ["MCP_URL", "https://other.example.com/mcp"],
  ])("rejects %s set to %s", (key, value) => {
    expect(() => validateProductionOrigins({ ...example, [key]: value })).toThrow(key);
  });
});
