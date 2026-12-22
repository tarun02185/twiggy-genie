import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { discoveryTools, type DiscoveryTool } from "../contracts/discovery";
import { getMenu, ReadToolError, searchRestaurants, viewCart } from "../commerce/discovery";
import type { Database } from "../db/client";

async function result(name: DiscoveryTool, traceId: string, run: () => Promise<object>): Promise<CallToolResult> {
  const started = Date.now();
  let content: Record<string, unknown>;
  let code = "OK";
  try {
    content = { ok: true, data: await run() };
  } catch (failure) {
    const error = failure instanceof ReadToolError
      ? failure : new ReadToolError("UNAVAILABLE", "The catalogue is temporarily unavailable.", true);
    code = error.code;
    content = { ok: false, error: { code, message: error.message, retryable: error.retryable } };
  }
  if (process.env.NODE_ENV !== "test") {
    console.info(JSON.stringify({ trace_id: traceId, tool: name, elapsed_ms: Date.now() - started, code }));
  }
  return { structuredContent: content, content: [{ type: "text", text: JSON.stringify(content) }], isError: code !== "OK" };
}

export function createDiscoveryServer(db: Database, ownerId: string, traceId: string): McpServer {
  const server = new McpServer({ name: "twiggy-genie", version: "0.1.0" }, { logger: {} });
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  server.registerTool("search_restaurants", {
    description: "Find open restaurants with a dish matching the current user's dietary needs and filters.",
    inputSchema: discoveryTools.search_restaurants.input,
    outputSchema: discoveryTools.search_restaurants.output,
    annotations: readOnly,
  }, (args) => result("search_restaurants", traceId, () => searchRestaurants(db, ownerId, args)));

  server.registerTool("get_menu", {
    description: "List eligible dishes at a specific restaurant in the current user's city.",
    inputSchema: discoveryTools.get_menu.input,
    outputSchema: discoveryTools.get_menu.output,
    annotations: readOnly,
  }, (args) => result("get_menu", traceId, () => getMenu(db, ownerId, args)));

  server.registerTool("view_cart", {
    description: "View the current user's cart and effective budget.",
    inputSchema: discoveryTools.view_cart.input,
    outputSchema: discoveryTools.view_cart.output,
    annotations: readOnly,
  }, () => result("view_cart", traceId, () => viewCart(db, ownerId)));
  return server;
}
