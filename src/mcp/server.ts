import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { discoveryTools, type DiscoveryTool } from "../contracts/discovery";
import { cartTools, type CartTool } from "../contracts/cart";
import { checkoutTools } from "../contracts/checkout";
import { orderTools } from "../contracts/orders";
import { getMenu, rankedSearch, type Personalization } from "../commerce/discovery";
import { mealAt } from "../commerce/dish-map";
import { reasonsKey, type Reason } from "../contracts/reasons";
import { loadDeliveredHistory } from "../memory/history";
import { buildTaste } from "../memory/taste";
import { recommendationSettings } from "../server/recommendations";
import { mutateCart, viewCart } from "../commerce/cart";
import { CommerceError } from "../commerce/error";
import { placeOrder, previewOrder } from "../commerce/checkout";
import { cancelOrder, trackOrder } from "../commerce/orders";
import type { Database } from "../db/client";
import type { McpPrincipal } from "../server/credentials";

async function result(name: DiscoveryTool | CartTool | keyof typeof checkoutTools | keyof typeof orderTools, traceId: string, run: () => Promise<object>): Promise<CallToolResult> {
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

/**
 * The ranking path for a verified principal. A standard signed-in Genie credential and a
 * live personal token are the customer's own channels: with a recommendation feature on,
 * both get the same personalization from the owner's delivered history (whichever channel
 * placed the orders) and the meal clock, for dish and restaurant grouping alike.
 * Evaluation tokens never read history or the meal clock.
 */
async function personalizationFor(db: Database, principal: McpPrincipal, traceId: string): Promise<Personalization | undefined> {
  const customer = (principal.kind === "genie" && principal.scope === "standard") || principal.kind === "personal";
  if (!customer) return undefined;
  const settings = recommendationSettings();
  if (!settings.memory && !settings.time) return undefined;
  let taste = null;
  if (settings.memory) {
    try {
      taste = buildTaste(await loadDeliveredHistory(db, principal.ownerId));
    } catch {
      // A history outage removes behavioural signals only; eligibility is unaffected.
      if (process.env.NODE_ENV !== "test") console.info(JSON.stringify({ trace_id: traceId, tool: "search_restaurants", history: "unavailable" }));
    }
  }
  return { taste, clockMeal: settings.time ? mealAt(settings.now) : null };
}

export function createDiscoveryServer(db: Database, principal: McpPrincipal, traceId: string): McpServer {
  const { ownerId } = principal;
  const server = new McpServer({ name: "twiggy-genie", version: "0.1.0" }, { logger: {} });
  const readOnly = { readOnlyHint: true, openWorldHint: false };
  const standard = (run: () => Promise<object>) => {
    if (principal.kind === "genie" && principal.scope === "place") throw new CommerceError("SCOPE_DENIED", "This credential is scoped to its review.");
    return run();
  };

  server.registerTool("search_restaurants", {
    description: "Find open restaurants with a dish matching the current user's dietary needs and filters. Set group to \"dish\" to list every eligible dish across restaurants instead of one per restaurant. prefer.meal orders comparable dish matches for a named meal.",
    inputSchema: discoveryTools.search_restaurants.input,
    outputSchema: discoveryTools.search_restaurants.output,
    annotations: readOnly,
  }, async (args) => {
    let reasons: Map<string, Reason> | undefined;
    const response = await result("search_restaurants", traceId, () => standard(async () => {
      const found = await rankedSearch(db, ownerId, args, await personalizationFor(db, principal, traceId));
      reasons = found.reasons;
      return found.data;
    }));
    // Private reasons are for the signed-in Genie adapter only; personal tokens get ordinary results.
    if (!response.isError && reasons?.size && principal.kind === "genie") response._meta = { [reasonsKey]: Object.fromEntries(reasons) };
    return response;
  });

  server.registerTool("get_menu", {
    description: "List eligible dishes at a specific restaurant in the current user's city.",
    inputSchema: discoveryTools.get_menu.input,
    outputSchema: discoveryTools.get_menu.output,
    annotations: readOnly,
  }, (args) => result("get_menu", traceId, () => standard(() => getMenu(db, ownerId, args, traceId))));

  server.registerTool("view_cart", {
    description: "View the current user's cart and effective budget.",
    inputSchema: discoveryTools.view_cart.input,
    outputSchema: discoveryTools.view_cart.output,
    annotations: readOnly,
  }, () => result("view_cart", traceId, () => standard(() => viewCart(db, ownerId, principal.kind === "genie" ? principal.conversationId : null))));
  const writes = { readOnlyHint: false, openWorldHint: false, destructiveHint: true };
  server.registerTool("add_to_cart", {
    description: "Add units of a dish, optionally with additional_items from the same restaurant in one all-or-nothing change. Only set replace_cart after the user approves replacing a different restaurant's cart.",
    inputSchema: cartTools.add_to_cart.input, outputSchema: cartTools.add_to_cart.output, annotations: writes,
  }, (args) => result("add_to_cart", traceId, () => standard(() => mutateCart(db, principal, { name: "add_to_cart", args }))));
  server.registerTool("update_cart_item", {
    description: "Set the absolute quantity of an existing cart item.",
    inputSchema: cartTools.update_cart_item.input, outputSchema: cartTools.update_cart_item.output, annotations: writes,
  }, (args) => result("update_cart_item", traceId, () => standard(() => mutateCart(db, principal, { name: "update_cart_item", args }))));
  server.registerTool("remove_from_cart", {
    description: "Remove a dish and all its units from the cart.",
    inputSchema: cartTools.remove_from_cart.input, outputSchema: cartTools.remove_from_cart.output, annotations: writes,
  }, (args) => result("remove_from_cart", traceId, () => standard(() => mutateCart(db, principal, { name: "remove_from_cart", args }))));
  server.registerTool("swap_cart_item", {
    description: "Transfer the units of one dish to another dish from the same restaurant.",
    inputSchema: cartTools.swap_cart_item.input, outputSchema: cartTools.swap_cart_item.output, annotations: writes,
  }, (args) => result("swap_cart_item", traceId, () => standard(() => mutateCart(db, principal, { name: "swap_cart_item", args }))));
  server.registerTool("preview_order", {
    description: "Prepare a short-lived review for the exact cart and delivery destination.",
    inputSchema: checkoutTools.preview_order.input, outputSchema: checkoutTools.preview_order.output, annotations: writes,
  }, (args) => result("preview_order", traceId, () => standard(() => previewOrder(db, principal, args, traceId))));
  server.registerTool("place_order", {
    description: "Place the reviewed simulated order after explicit approval. Personal clients must use the signed-in review page first.",
    inputSchema: checkoutTools.place_order.input, outputSchema: checkoutTools.place_order.output,
    annotations: { ...writes, idempotentHint: true },
  }, (args) => result("place_order", traceId, () => placeOrder(db, principal, args)));
  server.registerTool("track_order", {
    description: "Read the current delivery status and receipt for an owned order.",
    inputSchema: orderTools.track_order.input, outputSchema: orderTools.track_order.output, annotations: readOnly,
  }, ({ order_id }) => result("track_order", traceId, () => standard(() => trackOrder(db, ownerId, order_id))));
  server.registerTool("cancel_order", {
    description: "Cancel an owned order during the cancellation window after asking the user.",
    inputSchema: orderTools.cancel_order.input, outputSchema: orderTools.cancel_order.output,
    annotations: { ...writes, idempotentHint: true },
  }, ({ order_id }) => result("cancel_order", traceId, () => standard(() => cancelOrder(db, principal, order_id))));
  return server;
}
