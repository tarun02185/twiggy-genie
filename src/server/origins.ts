export function validateProductionOrigins(env: Record<string, string | undefined>): void {
  const configuredOrigin = env.APP_ORIGIN;
  const app = configuredOrigin ? URL.parse(configuredOrigin) : null;
  if (
    app?.protocol !== "https:" ||
    configuredOrigin !== app.origin ||
    !app.hostname.includes(".") ||
    app.hostname === "example.com" ||
    app.hostname.endsWith(".localhost") ||
    /^\d+\.\d+\.\d+\.\d+$/.test(app.hostname)
  ) {
    throw new Error("APP_ORIGIN must be the public HTTPS origin without a trailing slash.");
  }

  if (env.BETTER_AUTH_URL !== app.origin) {
    throw new Error("BETTER_AUTH_URL must match APP_ORIGIN.");
  }

  if (env.MCP_URL !== `${app.origin}/mcp`) {
    throw new Error("MCP_URL must be APP_ORIGIN followed by /mcp.");
  }
}
