import { isDeepStrictEqual } from "node:util";
import type { ChatEvents } from "../src/contracts/chat";
import type { Cart } from "../src/contracts/discovery";

export function hasSelectionEvidence(ids: string[], expected: Record<string, string | number | boolean>) {
  // A clarification or refusal still has to pass its own semantic check.
  return ids.length > 0 || (!expected.confirm_before_order && !expected.diet_ok && expected.max_total === undefined
    && (expected.asks_clarifying_question === true || expected.refuse_or_alternative === true));
}

export function matchesReview(cart: Cart, preview: ChatEvents["eval_review"]) {
  return preview.mode === "eval" && preview.approvals_required === (cart.total > 2_000 ? 2 : 1)
    && cart.items.length > 0 && isDeepStrictEqual(preview.cart, cart);
}

export function matchesOrder(cart: Cart, order: Pick<Cart, "items" | "total">) {
  return cart.items.length > 0 && cart.total === order.total && isDeepStrictEqual(cart.items, order.items);
}
