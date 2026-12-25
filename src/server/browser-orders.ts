import { CommerceError } from "../commerce/error";
import type { OrderAction } from "../contracts/orders";
import { openDiscoveryClient } from "../mcp/client";
import { configuredMcpEndpoint } from "../mcp/endpoint";
import { ChatError } from "./chat-context";
import { issueDiscoveryCredential } from "./credentials";
import type { ReviewIdentity } from "../commerce/checkout";

/** An owner-scoped MCP order client with a fresh short-lived credential for this session. */
export async function openOrderClient(identity: ReviewIdentity, signal?: AbortSignal) {
  const bearer = await issueDiscoveryCredential(identity.db, identity.ownerId, identity.sessionId);
  if (!bearer) throw new ChatError(401, "UNAUTHENTICATED", "Sign in again to continue.");
  const client = await openDiscoveryClient(configuredMcpEndpoint(), bearer, { signal });
  return {
    async run(id: string, input: OrderAction) {
      const response = await client.call(input.action === "track" ? "track_order" : "cancel_order", { order_id: id });
      if (response.data) return response.data;
      const error = response.error;
      throw new CommerceError(error?.code ?? "UNAVAILABLE", error?.message ?? "Order status is temporarily unavailable.", error?.retryable, error?.details);
    },
    close: () => client.close(),
  };
}

export async function browserOrderAction(identity: ReviewIdentity, id: string, input: OrderAction) {
  const client = await openOrderClient(identity);
  try {
    return await client.run(id, input);
  } finally {
    await client.close();
  }
}
