import { CommerceError } from "../commerce/error";
import type { OrderAction } from "../contracts/orders";
import { openDiscoveryClient } from "../mcp/client";
import { configuredMcpEndpoint } from "../mcp/endpoint";
import { ChatError } from "./chat-context";
import { issueDiscoveryCredential } from "./credentials";
import type { ReviewIdentity } from "../commerce/checkout";

export async function browserOrderAction(identity: ReviewIdentity, id: string, input: OrderAction) {
  const bearer = await issueDiscoveryCredential(identity.db, identity.ownerId, identity.sessionId);
  if (!bearer) throw new ChatError(401, "UNAUTHENTICATED", "Sign in again to continue.");
  const client = await openDiscoveryClient(configuredMcpEndpoint(), bearer);
  try {
    const response = await client.call(input.action === "track" ? "track_order" : "cancel_order", { order_id: id });
    if (response.data) return response.data;
    const error = response.error;
    throw new CommerceError(error?.code ?? "UNAVAILABLE", error?.message ?? "Order status is temporarily unavailable.", error?.retryable, error?.details);
  } finally {
    await client.close();
  }
}
