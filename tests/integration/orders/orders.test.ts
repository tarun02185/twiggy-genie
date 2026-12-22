import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mutateCart } from "../../../src/commerce/cart";
import { placeOrder, previewOrder } from "../../../src/commerce/checkout";
import { cancelOrder, listOrders, trackOrder } from "../../../src/commerce/orders";
import { cartTools } from "../../../src/contracts/cart";
import { createDatabase } from "../../../src/db/client";
import { dishes, orders, profiles, restaurants } from "../../../src/db/schema";
import { createEvaluationIdentity, resolveDiscoveryPrincipal } from "../../../src/server/credentials";
import { testDatabaseUrl } from "../database";

const dishId = "D9891";
const shopId = "R989";

describe.skipIf(!testDatabaseUrl)("T09 PostgreSQL order lifecycle", () => {
  let connection: ReturnType<typeof createDatabase>;
  const owners: string[] = [];
  beforeAll(async () => {
    connection = createDatabase(testDatabaseUrl!);
    await connection.db.insert(restaurants).values({
      id: shopId, city: "Delhi", name: "Tracking Fixture", cuisine: "South Indian", description: "",
      lat: 28.61, lng: 77.20, rating: 4.2, isOpen: true, openHours: "", priceBand: 1,
    });
    await connection.db.insert(dishes).values({
      id: dishId, restaurantId: shopId, name: "Original Dosa", vegType: "veg", jainFriendly: false,
      allergens: [], spiceLevel: 1, pricePaise: 12_000, prepMinutes: 9, rating: 4.1,
    });
  });

  afterAll(async () => {
    const { db, pool } = connection;
    if (owners.length) {
      await db.delete(orders).where(inArray(orders.ownerId, owners));
      await db.delete(profiles).where(inArray(profiles.id, owners));
    }
    await db.delete(dishes).where(eq(dishes.id, dishId));
    await db.delete(restaurants).where(eq(restaurants.id, shopId));
    await pool.end();
  });

  async function principal() {
    const { db } = connection;
    const token = await createEvaluationIdentity(db, { city: "Delhi", diet: "veg", allergens: [], budget: 500 });
    const owner = (await resolveDiscoveryPrincipal(db, token))!;
    owners.push(owner.ownerId);
    return owner;
  }

  async function placed() {
    const owner = await principal();
    const { db } = connection;
    await mutateCart(db, owner, { name: "add_to_cart", args: cartTools.add_to_cart.input.parse({ dish_id: dishId, quantity: 2 }) });
    const preview = await previewOrder(db, owner, { filters: {} });
    const result = await placeOrder(db, owner, { confirmation_id: preview.confirmation_id });
    if (!("order" in result) || !result.order) throw new Error("Expected an order.");
    return { owner, order: result.order };
  }

  it("tracks each exact threshold, retains snapshots and refuses cancellation at 45 seconds", async () => {
    const { db } = connection;
    const { owner, order } = await placed();
    const at = (seconds: number) => async () => new Date(Date.parse(order.placed_at) + seconds * 1_000);
    const steps = [
      [0, "PLACED", true], [14, "PLACED", true], [15, "ACCEPTED", true], [44, "ACCEPTED", true],
      [45, "PREPARING", false], [89, "PREPARING", false], [90, "OUT_FOR_DELIVERY", false],
      [149, "OUT_FOR_DELIVERY", false], [150, "DELIVERED", false],
    ] as const;
    for (const [seconds, status, cancellable] of steps) {
      await expect(trackOrder(db, owner.ownerId, order.order_id, at(seconds))).resolves.toMatchObject({ status, cancellable });
    }
    await expect(cancelOrder(db, owner, order.order_id, at(45))).rejects.toMatchObject({ code: "TOO_LATE", details: { status: "PREPARING" } });
    await db.update(dishes).set({ name: "Renamed Dosa", pricePaise: 14_000 }).where(eq(dishes.id, dishId));
    try {
      await expect(trackOrder(db, owner.ownerId, order.order_id, at(160))).resolves.toMatchObject({
        status: "DELIVERED", total: 240, items: [{ name: "Original Dosa", unit_price: 120, quantity: 2 }],
      });
      await expect(cancelOrder(db, owner, order.order_id, at(160))).rejects.toMatchObject({ code: "TOO_LATE" });
    } finally {
      await db.update(dishes).set({ name: "Original Dosa", pricePaise: 12_000 }).where(eq(dishes.id, dishId));
    }
  });

  it("cancels just before preparation and keeps foreign IDs out of tracking, history and cancellation", async () => {
    const { db } = connection;
    const { owner, order } = await placed();
    const outsider = await principal();
    const at = (seconds: number) => async () => new Date(Date.parse(order.placed_at) + seconds * 1_000);
    await expect(trackOrder(db, outsider.ownerId, order.order_id, at(20))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(cancelOrder(db, outsider, order.order_id, at(20))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(listOrders(db, outsider.ownerId, order.order_id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const result = await cancelOrder(db, owner, order.order_id, at(44));
    expect(result).toMatchObject({ status: "CANCELLED", cancellable: false });
    await expect(cancelOrder(db, owner, order.order_id, at(150))).resolves.toEqual(result);
    await expect(trackOrder(db, owner.ownerId, order.order_id, at(200))).resolves.toEqual(result);
    const history = await listOrders(db, owner.ownerId);
    expect(history.orders).toMatchObject([{ order_id: order.order_id, restaurant_name: "Tracking Fixture", status: "CANCELLED" }]);
    expect((await listOrders(db, outsider.ownerId)).orders).toEqual([]);
  });
});
