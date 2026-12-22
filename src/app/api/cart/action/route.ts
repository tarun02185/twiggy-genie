import { and, eq } from "drizzle-orm";
import { genieReviewId } from "../../../../commerce/checkout";
import { browserCartAction } from "../../../../contracts/cart";
import { conversations } from "../../../../db/schema";
import { openDiscoveryClient } from "../../../../mcp/client";
import { configuredMcpEndpoint } from "../../../../mcp/endpoint";
import { ChatError, chatProblem, getWebContext } from "../../../../server/chat-context";
import { issueDiscoveryCredential } from "../../../../server/credentials";
import { privateJson, readJson } from "../../../../server/http";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const context = await getWebContext(request, true);
    const parsed = browserCartAction.safeParse(await readJson(request));
    if (!parsed.success) throw new ChatError(400, "INVALID_INPUT", "Send a valid cart action.");
    const input = parsed.data;
    if (input.conversation_id) {
      const [room] = await context.db.select({ id: conversations.id }).from(conversations).where(and(
        eq(conversations.ownerId, context.ownerId), eq(conversations.id, input.conversation_id),
      ));
      if (!room) throw new ChatError(404, "NOT_FOUND", "That conversation is unavailable.");
    }
    const bearer = await issueDiscoveryCredential(context.db, context.ownerId, context.sessionId, input.conversation_id);
    if (!bearer) throw new ChatError(401, "UNAUTHENTICATED", "Sign in again to continue.");
    const client = await openDiscoveryClient(configuredMcpEndpoint(), bearer);
    try {
      if (input.action === "preview") {
        const preview = await client.call("preview_order", input.args);
        if (!preview.data) {
          return privateJson(preview, preview.error?.code === "STALE_CART" || preview.error?.code === "PREVIEW_STALE" ? 409 : preview.error?.retryable ? 503 : 422);
        }
        const review_id = await genieReviewId(context, preview.data.confirmation_id);
        return privateJson({ ok: true, data: { review_id } });
      }
      const request_id = input.client_id;
      const response = await (input.action === "view" ? client.call("view_cart", {})
        : input.action === "add" ? client.call("add_to_cart", { ...input.args, request_id })
          : input.action === "set" ? client.call("update_cart_item", { ...input.args, request_id })
            : input.action === "remove" ? client.call("remove_from_cart", { ...input.args, request_id })
              : client.call("swap_cart_item", { ...input.args, request_id }));
      if (response.ok) return privateJson(response);
      const error = response.error!;
      const status = error.code === "NOT_FOUND" ? 404 : error.retryable ? 503
        : ["STALE_CART", "KEY_REUSE", "RESTAURANT_SWITCH"].includes(error.code) ? 409 : 422;
      return privateJson(response, status);
    } finally {
      await client.close();
    }
  } catch (error) {
    return chatProblem(error);
  }
}
