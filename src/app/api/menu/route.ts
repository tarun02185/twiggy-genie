import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { restrictionSummary } from "../../../ai/language";
import { mergeRestrictions } from "../../../commerce/policy";
import { conversationState } from "../../../contracts/chat";
import { restaurantIdSchema } from "../../../contracts/discovery";
import { conversations } from "../../../db/schema";
import { openDiscoveryClient } from "../../../mcp/client";
import { configuredMcpEndpoint } from "../../../mcp/endpoint";
import { ChatError, chatProblem, getWebContext } from "../../../server/chat-context";
import { issueDiscoveryCredential } from "../../../server/credentials";
import { privateJson } from "../../../server/http";

export const runtime = "nodejs";

const query = z.strictObject({
  restaurant_id: restaurantIdSchema,
  conversation_id: z.uuid().optional(),
  offset: z.coerce.number().int().min(0).max(100).default(0),
});

// Read-only full-menu browsing for the drawer. It goes through the same MCP
// tool and policy as chat, using the conversation's active restrictions, and
// never changes the cart or the conversation.
export async function GET(request: Request) {
  try {
    const context = await getWebContext(request);
    const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) throw new ChatError(400, "INVALID_INPUT", "Choose a restaurant menu to open.");
    const input = parsed.data;
    let hard = {};
    let prefer: { min_spice?: number; max_spice?: number } | undefined;
    if (input.conversation_id) {
      const [room] = await context.db.select({ state: conversations.state }).from(conversations).where(and(
        eq(conversations.ownerId, context.ownerId), eq(conversations.id, input.conversation_id),
      ));
      if (!room) throw new ChatError(404, "NOT_FOUND", "That conversation is unavailable.");
      const state = conversationState.parse(room.state);
      // An unresolved allergy the customer mentioned is left out of browsing too (not stored as a restriction).
      hard = state.caution ? mergeRestrictions(state.hard, { avoid: state.caution.avoid }) : state.hard;
      prefer = state.soft.spice === "hot" ? { min_spice: 4 } : state.soft.spice === "mild" ? { max_spice: 2 } : undefined;
    }
    const bearer = await issueDiscoveryCredential(context.db, context.ownerId, context.sessionId, input.conversation_id);
    if (!bearer) throw new ChatError(401, "UNAUTHENTICATED", "Sign in again to continue.");
    const client = await openDiscoveryClient(configuredMcpEndpoint(), bearer);
    try {
      const menu = await client.call("get_menu", {
        restaurant_id: input.restaurant_id, filters: hard, prefer, limit: 12, offset: input.offset, include_unavailable: input.offset === 0,
      });
      if (!menu.data) return privateJson(menu, menu.error?.code === "NOT_FOUND" ? 404 : menu.error?.retryable ? 503 : 422);
      return privateJson({ ok: true, data: { ...menu.data, restrictions: restrictionSummary({ diet: context.diet, allergens: context.allergens }, hard) } });
    } finally {
      await client.close();
    }
  } catch (error) {
    return chatProblem(error);
  }
}
