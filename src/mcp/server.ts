import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { discoveryTools, type DiscoveryTool } from "../contracts/discovery";
import { cartTools, type CartTool } from "../contracts/cart";
import { getMenu, searchRestaurants } from "../commerce/discovery";
import { mutateCart, viewCart } from "../commerce/cart";
import { CommerceError } from "../commerce/error";
import type { Database } from "../db/client";
import type { McpPrincipal } from "../server/credentials";

async function result(name: DiscoveryTool | CartTool, traceId: string, run: () => Promise<object>): Promise<CallToolResult> {
  const started = Date.now();
  let content: Record<string, unknown>;
  let code = "OK";
  try {
    content = { ok: true, data: await run() };
  } catch (failure) {
    const error = failure instanceof CommerceError
      ? failure : new CommerceError("UNAVAILABLE", "Commerce is temporarily unavailable.", true);
    code = error.code;
    content = { ok: false, error: { code, message: error.message, retryable: error.retryable, ...(error.details && { details: error.details }) } };
  }
  if (process.env.NODE_ENV !== "test") {
    console.info(JSON.stringify({ trace_id: traceId, tool: name, elapsed_ms: Date.now() - started, code }));
  }
  return { structuredContent: content, content: [{ type: "text", text: JSON.stringify(content) }], isError: code !== "OK" };
}

export function createDiscoveryServer(db: Database, principal: McpPrincipal, traceId: string): McpServer {
  const { ownerId } = principal;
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
  }, () => result("view_cart", traceId, () => viewCart(db, ownerId, principal.kind === "genie" ? principal.conversationId : null)));
  const writes = { readOnlyHint: false, openWorldHint: false, destructiveHint: true };
  server.registerTool("add_to_cart", {
    description: "Add units of a dish. Only set replace_cart after the user approves replacing a different restaurant's cart.",
    inputSchema: cartTools.add_to_cart.input, outputSchema: cartTools.add_to_cart.output, annotations: writes,
  }, (args) => result("add_to_cart", traceId, () => mutateCart(db, principal, { name: "add_to_cart", args })));
  server.registerTool("update_cart_item", {
    description: "Set the absolute quantity of an existing cart item.",
    inputSchema: cartTools.update_cart_item.input, outputSchema: cartTools.update_cart_item.output, annotations: writes,
  }, (args) => result("update_cart_item", traceId, () => mutateCart(db, principal, { name: "update_cart_item", args })));
  server.registerTool("remove_from_cart", {
    description: "Remove a dish and all its units from the cart.",
    inputSchema: cartTools.remove_from_cart.input, outputSchema: cartTools.remove_from_cart.output, annotations: writes,
  }, (args) => result("remove_from_cart", traceId, () => mutateCart(db, principal, { name: "remove_from_cart", args })));
  server.registerTool("swap_cart_item", {
    description: "Transfer the units of one dish to another dish from the same restaurant.",
    inputSchema: cartTools.swap_cart_item.input, outputSchema: cartTools.swap_cart_item.output, annotations: writes,
  }, (args) => result("swap_cart_item", traceId, () => mutateCart(db, principal, { name: "swap_cart_item", args })));
  return server;
}
