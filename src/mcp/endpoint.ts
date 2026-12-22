export function configuredMcpEndpoint(): URL {
  const origin = process.env.APP_ORIGIN;
  const raw = process.env.MCP_URL;
  const url = raw ? URL.parse(raw) : null;
  const local = url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    !url || origin !== url.origin || raw !== `${url.origin}/mcp`
    || !(url.protocol === "https:" || (url.protocol === "http:" && local))
  ) {
    throw new Error("Configure MCP_URL as APP_ORIGIN followed by /mcp.");
  }
  return url;
}
