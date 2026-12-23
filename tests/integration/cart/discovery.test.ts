import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { searchInput } from "../../../src/contracts/discovery";
import { searchRestaurants } from "../../../src/commerce/discovery";
import { createDatabase } from "../../../src/db/client";
import { dishes, profiles } from "../../../src/db/schema";
import { createEvaluationIdentity, resolveDiscoveryPrincipal } from "../../../src/server/credentials";
import { testDatabaseUrl } from "../database";

// search_restaurants keeps its restaurant-level default; group "dish" lists every
// eligible dish across restaurants, ranked, with restaurant variety among equals.
describe.skipIf(!testDatabaseUrl)("dish-level and restaurant-level discovery", () => {
  const owners: string[] = [];
  let connection: ReturnType<typeof createDatabase>;
  let seeded = false;
  let ownerId = "";

  beforeAll(async () => {
    connection = createDatabase(testDatabaseUrl!);
    seeded = (await connection.db.select({ id: dishes.id }).from(dishes).where(eq(dishes.id, "D2114"))).length > 0;
    const token = await createEvaluationIdentity(connection.db, { city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 5_000 });
    ownerId = (await resolveDiscoveryPrincipal(connection.db, token))!.ownerId;
    owners.push(ownerId);
  });
  afterAll(async () => {
    for (const id of owners) await connection.db.delete(profiles).where(eq(profiles.id, id));
    await connection.pool.end();
  });

  const search = (input: object) => searchRestaurants(connection.db, ownerId, searchInput.parse(input));

  it("returns every matching dish across restaurants, dealt round-robin, with stable pagination", async ({ skip }) => {
    if (!seeded) skip();
    const all = await search({ filters: { query: "dosa" }, group: "dish", limit: 25 });
    expect(all.matching).toBe(all.matches.length);
    expect(all.matches.every((offer) => /dosa/i.test(offer.best.name) && offer.best.veg_type === "veg" && !offer.best.allergens.includes("peanut"))).toBe(true);
    const restaurants = [...new Set(all.matches.map((offer) => offer.restaurant.restaurant_id))];
    // More dishes than restaurants: not one dish per restaurant.
    expect(all.matches.length).toBeGreaterThan(restaurants.length);
    // Equal matches alternate between restaurants before repeating one.
    expect(new Set(all.matches.slice(0, restaurants.length).map((offer) => offer.restaurant.restaurant_id)).size).toBe(restaurants.length);
    const first = await search({ filters: { query: "dosa" }, group: "dish", limit: 5 });
    const second = await search({ filters: { query: "dosa" }, group: "dish", limit: 5, offset: 5 });
    expect(first.next_offset).toBe(5);
    expect([...first.matches, ...second.matches].map((offer) => offer.best.dish_id)).toEqual(all.matches.slice(0, 10).map((offer) => offer.best.dish_id));

    // Restaurant level keeps one offer per restaurant and also matches restaurant names
    // ("Dosa Junction 7"); dish level lists only dishes named after the food.
    const byRestaurant = await search({ filters: { query: "dosa" }, limit: 25 });
    const ids = byRestaurant.matches.map((offer) => offer.restaurant.restaurant_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(restaurants));
    expect(ids.length).toBeGreaterThan(restaurants.length);
  });

  it("uses cuisine or restaurant words only when no dish name matches, and ranks taste before rating", async ({ skip }) => {
    if (!seeded) skip();
    const chinese = await search({ filters: { query: "chinese" }, group: "dish", limit: 25 });
    expect(chinese.matches.length).toBeGreaterThan(3);
    expect(chinese.matches.every((offer) => offer.restaurant.cuisine === "Chinese")).toBe(true);
    const named = await search({ filters: { query: "masala dosa" }, group: "dish", limit: 25 });
    expect(named.matches.every((offer) => /masala dosa/i.test(offer.best.name))).toBe(true);
    const hot = await search({ filters: {}, prefer: { min_spice: 4 }, group: "dish", limit: 25 });
    const levels = hot.matches.map((offer) => offer.best.spice_level >= 4);
    // Every dish meeting the taste preference comes before any that does not.
    expect(levels.indexOf(false) === -1 || levels.slice(levels.indexOf(false)).every((meets) => !meets)).toBe(true);
    expect(new Set(hot.matches.slice(0, 10).map((offer) => offer.restaurant.restaurant_id)).size).toBeGreaterThan(5);
  });
});
