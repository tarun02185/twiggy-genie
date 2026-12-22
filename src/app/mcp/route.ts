import { randomUUID } from "node:crypto";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getDatabase } from "../../db/client";
import { configuredMcpEndpoint } from "../../mcp/endpoint";
import { createDiscoveryServer } from "../../mcp/server";
import { resolveDiscoveryPrincipal } from "../../server/credentials";
import { problem } from "../../server/http";
import { consumeRateWindow } from "../../server/rate";

export const runtime = "nodejs";

async function handle(request: Request): Promise<Response> {
  try {
    const endpoint = configuredMcpEndpoint();
    const origin = request.headers.get("origin");
    const host = request.headers.get("host") ?? new URL(request.url).host;
    if ((origin !== null && origin !== endpoint.origin) || host !== endpoint.host) {
      return problem(403, "ORIGIN_DENIED", "This request origin is unavailable.");
    }
    const bearer = /^Bearer ([^\s,]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    const unauthenticated = () => problem(401, "UNAUTHENTICATED", "A valid MCP bearer is required.", {
      "WWW-Authenticate": 'Bearer realm="twiggy-genie"',
    });
    if (!bearer) return unauthenticated();
    const db = getDatabase();
    const principal = await resolveDiscoveryPrincipal(db, bearer);
    if (!principal) return unauthenticated();
    if (!principal.allowed) return problem(403, "SCOPE_DENIED", "This credential cannot use discovery tools.");
    if (request.method !== "POST") return problem(405, "METHOD_NOT_ALLOWED", "Use POST for MCP exchange.", { Allow: "POST" });

    const rate = await consumeRateWindow(db, "mcp", principal.credentialId, 180);
    if (!rate.allowed) {
      return problem(429, "RATE_LIMITED", "Try again after the current window.", { "Retry-After": String(rate.retryAfter) });
    }
    const traceId = z.uuid().safeParse(request.headers.get("x-twiggy-trace")).data ?? randomUUID();
    const handler = createMcpHandler(() => createDiscoveryServer(db, principal.ownerId, traceId), {
      legacy: "stateless",
      maxRequestBodySize: 64 * 1024,
      logger: {},
    });
    const response = await handler.fetch(request);
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  } catch {
    return problem(503, "UNAVAILABLE", "MCP is temporarily unavailable.");
  }
}

export { handle as GET, handle as POST, handle as DELETE };
