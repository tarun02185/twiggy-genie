import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cartTools } from "../../../src/contracts/cart";
import { mutateCart, viewCart } from "../../../src/commerce/cart";
import { createDatabase } from "../../../src/db/client";
import { dishes, profiles, receipts } from "../../../src/db/schema";
import { createEvaluationIdentity, resolveDiscoveryPrincipal } from "../../../src/server/credentials";
import { testDatabaseUrl } from "../database";

// Multi-dish add_to_cart: every requested line is validated together against the
// projected basket inside one transaction, under one receipt. Either every dish is
// added or nothing changes.
describe.skipIf(!testDatabaseUrl)("atomic multi-dish cart changes", () => {
  const owners: string[] = [];
  let connection: ReturnType<typeof createDatabase>;
  let seeded = false;

  beforeAll(async () => {
    connection = createDatabase(testDatabaseUrl!);
    seeded = (await connection.db.select({ id: dishes.id }).from(dishes).where(eq(dishes.id, "D2114"))).length > 0;
  });
  afterAll(async () => {
    for (const id of owners) await connection.db.delete(profiles).where(eq(profiles.id, id));
    await connection.pool.end();
  });

  async function shopper(budget = 2_000) {
    const token = await createEvaluationIdentity(connection.db, { city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget });
    const principal = (await resolveDiscoveryPrincipal(connection.db, token))!;
    owners.push(principal.ownerId);
    const add = (args: object) => mutateCart(connection.db, principal, { name: "add_to_cart", args: cartTools.add_to_cart.input.parse(args) });
    const cart = () => viewCart(connection.db, principal.ownerId);
    return { principal, add, cart };
  }

  it("adds several dishes in one version change and one receipt", async ({ skip }) => {
    if (!seeded) skip();
    const { principal, add } = await shopper();
    const request_id = randomUUID();
    const cart = await add({ request_id, expected_version: 0, dish_id: "D2114", quantity: 2, additional_items: [{ dish_id: "D2101", quantity: 1 }] });
    expect(cart).toMatchObject({ version: 1, restaurant_id: "R085", total: 272 * 3 });
    expect(cart.items.map((line) => [line.dish_id, line.quantity])).toEqual([["D2101", 1], ["D2114", 2]]);
    const saved = await connection.db.select().from(receipts).where(and(eq(receipts.ownerId, principal.ownerId), eq(receipts.requestId, request_id)));
    expect(saved).toHaveLength(1);
    // A dish already in the cart is topped up, not duplicated.
    const more = await add({ request_id: randomUUID(), expected_version: 1, dish_id: "D2118", additional_items: [{ dish_id: "D2114", quantity: 1 }] });
    expect(more.items.map((line) => [line.dish_id, line.quantity])).toEqual([["D2101", 1], ["D2114", 3], ["D2118", 1]]);
    expect(more.version).toBe(2);
  });

  it("rejects the whole change when any line fails, leaving the cart exactly as it was", async ({ skip }) => {
    if (!seeded) skip();
    const { add, cart } = await shopper(600);
    const before = await add({ request_id: randomUUID(), expected_version: 0, dish_id: "D2118" });
    const attempt = (args: object) => add({ request_id: randomUUID(), expected_version: before.version, dish_id: "D2114", ...args });
    await expect(attempt({ additional_items: [{ dish_id: "D2103", quantity: 1 }] })).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });
    await expect(attempt({ additional_items: [{ dish_id: "D2121", quantity: 1 }] })).rejects.toMatchObject({ code: "DIET_CONFLICT" });
    // 272 already + 272 + 341 = 885, above the ₹600 profile budget.
    await expect(attempt({ additional_items: [{ dish_id: "D2110", quantity: 1 }] })).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    await expect(attempt({ filters: { max_eta: 20 }, additional_items: [{ dish_id: "D2108", quantity: 1 }] })).rejects.toMatchObject({ code: "ETA_EXCEEDED" });
    await expect(attempt({ additional_items: [{ dish_id: "D0001", quantity: 1 }] })).rejects.toMatchObject({ code: "FILTER_CONFLICT" });
    await expect(attempt({ additional_items: [{ dish_id: "D2114", quantity: 1 }] })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(attempt({ additional_items: [{ dish_id: "D9999", quantity: 1 }] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(add({ request_id: randomUUID(), expected_version: before.version + 1, dish_id: "D2114", additional_items: [{ dish_id: "D2101", quantity: 1 }] }))
      .rejects.toMatchObject({ code: "STALE_CART" });
    expect(await cart()).toMatchObject({ version: before.version, total: before.total, items: before.items });
  });

  it("enforces the per-line quantity limit across existing and incoming units", async ({ skip }) => {
    if (!seeded) skip();
    const { add, cart } = await shopper(20_000);
    const before = await add({ request_id: randomUUID(), expected_version: 0, dish_id: "D2118", quantity: 49 });
    await expect(add({ request_id: randomUUID(), expected_version: before.version, dish_id: "D2101", additional_items: [{ dish_id: "D2118", quantity: 2 }] }))
      .rejects.toMatchObject({ code: "QUANTITY_LIMIT" });
    expect(await cart()).toMatchObject({ version: before.version, items: [{ dish_id: "D2118", quantity: 49 }] });
  });

  it("replays a retried request without adding twice and refuses reuse of its key for different dishes", async ({ skip }) => {
    if (!seeded) skip();
    const { add, cart } = await shopper();
    const args = { request_id: randomUUID(), expected_version: 0, dish_id: "D2114", additional_items: [{ dish_id: "D2101", quantity: 2 }] };
    const first = await add(args);
    await expect(add(args)).resolves.toEqual(first);
    await expect(add({ ...args, additional_items: [{ dish_id: "D2118", quantity: 2 }] })).rejects.toMatchObject({ code: "KEY_REUSE" });
    expect(await cart()).toMatchObject({ version: 1, items: [{ dish_id: "D2101", quantity: 2 }, { dish_id: "D2114", quantity: 1 }] });
  });

  it("serializes concurrent multi-dish adds so exactly one applies", async ({ skip }) => {
    if (!seeded) skip();
    const { add, cart } = await shopper();
    const outcomes = await Promise.allSettled([
      add({ request_id: randomUUID(), expected_version: 0, dish_id: "D2114", additional_items: [{ dish_id: "D2101", quantity: 1 }] }),
      add({ request_id: randomUUID(), expected_version: 0, dish_id: "D2118", additional_items: [{ dish_id: "D2124", quantity: 1 }] }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find((outcome) => outcome.status === "rejected")).toMatchObject({ reason: { code: "STALE_CART" } });
    const final = await cart();
    expect(final.version).toBe(1);
    expect(final.items).toHaveLength(2);
  });
});
