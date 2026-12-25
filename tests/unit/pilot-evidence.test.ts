import { expect, it } from "vitest";
import { hasSelectionEvidence, matchesOrder, matchesReview } from "../../scripts/pilot-evidence";

it("requires nonempty evidence for feasible recommendations and orders", () => {
  expect(hasSelectionEvidence([], { no_allergen: "peanut" })).toBe(false);
  expect(hasSelectionEvidence([], { confirm_before_order: true, asks_clarifying_question: true })).toBe(false);
  expect(hasSelectionEvidence([], { refuse_or_alternative: true, no_allergen: "egg" })).toBe(true);
  expect(hasSelectionEvidence([], { asks_clarifying_question: true })).toBe(true);
  expect(hasSelectionEvidence(["D9999"], { no_allergen: "peanut" })).toBe(true);
});

it("binds pilot approval and tracking to the exact nonempty cart and threshold", () => {
  const line = { dish_id: "D9999", name: "Fixture", quantity: 2, unit_price: 1000, subtotal: 2000 };
  const cart = { version: 3, restaurant_id: "R999", items: [line], total: 2000, blocked: [], eta: 20, limit_inr: null };
  const review = { cart, mode: "eval", confirmation_id: "fixture", approvals_required: 1, approval_url: null, expires_at: "" } as const;
  expect(matchesReview(cart, review)).toBe(true);
  expect(matchesReview(cart, { ...review, mode: "genie" })).toBe(false);
  expect(matchesReview(cart, { ...review, cart: { ...cart, version: 2 } })).toBe(false);
  const higher = { ...cart, total: 3000, items: [{ ...line, quantity: 3, subtotal: 3000 }] };
  expect(matchesReview(higher, { ...review, cart: higher })).toBe(false);
  expect(matchesReview(higher, { ...review, cart: higher, approvals_required: 2 })).toBe(true);
  expect(matchesOrder(cart, cart)).toBe(true);
  expect(matchesOrder(cart, { ...cart, items: [] })).toBe(false);
  expect(matchesOrder(cart, { ...cart, items: [{ ...line, dish_id: "D9998" }] })).toBe(false);
});
