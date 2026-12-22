import { CommerceError } from "../commerce/error";
import { readReview, type ReviewIdentity } from "../commerce/checkout";
import { openDiscoveryClient } from "../mcp/client";
import { configuredMcpEndpoint } from "../mcp/endpoint";
import { ChatError, chatProblem } from "./chat-context";
import { issuePlacementCredential } from "./credentials";
import { openConfirmation } from "./review-secret";

export function reviewProblem(error: unknown) {
  if (!(error instanceof CommerceError)) return chatProblem(error);
  const status = error.code === "NOT_FOUND" ? 404 : error.retryable ? 503
    : ["PREVIEW_STALE", "PREVIEW_EXPIRED", "STAGE_INVALID", "ALREADY_PLACED"].includes(error.code) ? 409 : 422;
  return chatProblem(new ChatError(status, error.code, error.message, error.details));
}

export async function completeApprovedGenieReview(identity: ReviewIdentity, id: string) {
  const credential = await issuePlacementCredential(identity.db, identity.ownerId, identity.sessionId, id);
  if (!credential) {
    const review = await readReview(identity, id);
    if (review.order_id) return { status: review.status, order_id: review.order_id };
    throw new CommerceError("PREVIEW_STALE", "The approval is no longer current.");
  }
  const client = await openDiscoveryClient(configuredMcpEndpoint(), credential.token);
  try {
    const result = await client.call("place_order", {
      confirmation_id: openConfirmation(credential.encrypted, identity.ownerId, id),
    });
    if (result.data && "order" in result.data) {
      return { status: "consumed" as const, order_id: result.data.order.order_id, order: result.data.order };
    }
    if (result.error?.code === "ALREADY_PLACED") {
      const review = await readReview(identity, id);
      if (review.order_id) return { status: review.status, order_id: review.order_id };
    }
    const error = result.error;
    throw new CommerceError(error?.code ?? "UNAVAILABLE", error?.message ?? "Could not confirm placement. Check your review again.", error?.retryable);
  } finally {
    await client.close();
  }
}
