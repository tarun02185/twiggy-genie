import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cartTools, type CartMutation } from "../../../src/contracts/cart";
import { searchInput, menuInput } from "../../../src/contracts/discovery";
import { mutateCart, viewCart } from "../../../src/commerce/cart";
import { getMenu, searchRestaurants } from "../../../src/commerce/discovery";
import { createDatabase } from "../../../src/db/client";
import { dishes, profiles } from "../../../src/db/schema";
import { createEvaluationIdentity, resolveDiscoveryPrincipal } from "../../../src/server/credentials";
import { testDatabaseUrl } from "../database";

describe.skipIf(!testDatabaseUrl)("T04 and T05 with the seeded catalogue", () => {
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

  async function identity(diet: "veg" | "jain" = "veg", budget = 600) {
    const token = await createEvaluationIdentity(connection.db, { city: "Bengaluru", diet, allergens: ["peanut"], budget });
    const principal = (await resolveDiscoveryPrincipal(connection.db, token))!;
    owners.push(principal.ownerId);
    return principal;
  }

  it("filters and ranks the same dish with inclusive price, ETA and rating boundaries", async ({ skip }) => {
    if (!seeded) skip();
    const { ownerId } = await identity();
    const read = (filters: object, offset = 0) => getMenu(connection.db, ownerId,
      menuInput.parse({ restaurant_id: "R085", filters, limit: 1, offset }));
    const exact = await read({ min_spice: 4, min_rating: 4.6, min_dish_rating: 4.7, max_price: 272, max_eta: 19 });
    expect(exact.dishes[0]).toMatchObject({ dish_id: "D2114", price: 272, eta: 19 });
    expect((await read({ min_spice: 4, min_dish_rating: 4.7, max_price: 271, max_eta: 19 })).dishes).toEqual([]);
    expect((await read({ min_rating: 4.7 })).dishes).toEqual([]);
    const first = await read({});
    expect(first.next_offset).toBe(1);
    expect((await read({}, 1)).dishes[0].dish_id).not.toBe(first.dishes[0].dish_id);
    const closed = await getMenu(connection.db, ownerId, menuInput.parse({ restaurant_id: "R013" }));
    expect(closed).toMatchObject({ restaurant: { is_open: false }, dishes: [] });
    const named = await searchRestaurants(connection.db, ownerId, searchInput.parse({ filters: { query: "Sweet Corner 85" } }));
    expect(named.matches.map((item) => item.restaurant.restaurant_id)).toEqual(["R085"]);
  });

  it("rechecks constraints, rolls back swaps, and serializes concurrent edits", async ({ skip }) => {
    if (!seeded) skip();
    const principal = await identity();
    const run = (mutation: CartMutation) => mutateCart(connection.db, principal, mutation);
    const add = (dish_id: string, options: object = {}) => run({ name: "add_to_cart", args: cartTools.add_to_cart.input.parse({ dish_id, ...options }) });
    await expect(add("D2103")).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });
    await expect(add("D2121")).rejects.toMatchObject({ code: "DIET_CONFLICT" });
    const jain = await identity("jain");
    await expect(mutateCart(connection.db, jain, { name: "add_to_cart", args: cartTools.add_to_cart.input.parse({ dish_id: "D2114" }) }))
      .rejects.toMatchObject({ code: "DIET_CONFLICT" });
    await expect(add("D2114", { filters: { max_eta: 18 } })).rejects.toMatchObject({ code: "ETA_EXCEEDED" });
    const request_id = randomUUID();
    const first = await add("D2114", { request_id, expected_version: 0, filters: { max_total: 550 } });
    await expect(add("D2114", { request_id, expected_version: 0, filters: { max_total: 550 } })).resolves.toEqual(first);
    const set = (quantity: number) => run({ name: "update_cart_item", args: cartTools.update_cart_item.input.parse({
      dish_id: "D2114", quantity, expected_version: 1, request_id: randomUUID(),
    }) });
    const outcomes = await Promise.allSettled([set(2), set(2)]);
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find((result) => result.status === "rejected")).toMatchObject({ reason: { code: "STALE_CART" } });
    expect(await viewCart(connection.db, principal.ownerId)).toMatchObject({ version: 2, total: 544, limit_inr: 550 });
    const swap = (replacement_id: string) => run({ name: "swap_cart_item", args: cartTools.swap_cart_item.input.parse({
      dish_id: "D2114", replacement_id, expected_version: 2,
    }) });
    await expect(swap("D2121")).rejects.toMatchObject({ code: "DIET_CONFLICT" });
    expect(await viewCart(connection.db, principal.ownerId)).toMatchObject({ version: 2, items: [{ dish_id: "D2114", quantity: 2 }] });
    expect(await swap("D2101")).toMatchObject({ version: 3, eta: 22, items: [{ dish_id: "D2101", quantity: 2 }] });
    await expect(add("D0001")).rejects.toMatchObject({ code: "RESTAURANT_SWITCH" });
    await expect(add("D0001", { replace_cart: true })).rejects.toMatchObject({ code: "RESTAURANT_SWITCH" });
    expect(await add("D0001", { replace_cart: true, expected_version: 3 })).toMatchObject({
      version: 4, restaurant_id: "R001", items: [{ dish_id: "D0001", quantity: 1 }],
    });
  });
});
