import { and, desc, eq, lt, or } from "drizzle-orm";
import type { Order } from "../contracts/checkout";
import { deliverySteps, type OrderSummary } from "../contracts/orders";
import type { Database } from "../db/client";
import { orderItems, orders } from "../db/schema";
import { liveCredential, type McpPrincipal } from "../server/credentials";
import { readOnly, type Transaction } from "./catalogue";
import { databaseNow } from "./checkout";
import { CommerceError } from "./error";

type Row = typeof orders.$inferSelect;
type Clock = (tx: Transaction) => Promise<Date>;
const missing = () => new CommerceError("NOT_FOUND", "That order is unavailable.");
const owned = (ownerId: string, id: string) => and(eq(orders.ownerId, ownerId), eq(orders.id, id));

export function deliveryStatus(order: Pick<Row, "placedAt" | "cancelledAt">, now: Date): Order["status"] {
  if (order.cancelledAt) return "CANCELLED";
  const elapsed = (now.getTime() - order.placedAt.getTime()) / 1_000;
  return deliverySteps.findLast((step) => elapsed >= step.seconds)?.status ?? "PLACED";
}

function summary(row: Row, now: Date): OrderSummary {
  return {
    order_id: row.id, restaurant_name: row.restaurantName,
    status: deliveryStatus(row, now), total: row.totalPaise / 100, placed_at: row.placedAt.toISOString(),
  };
}

async function receipt(tx: Transaction, row: Row, now: Date): Promise<Order> {
  const items = await tx.select().from(orderItems).where(and(eq(orderItems.ownerId, row.ownerId), eq(orderItems.orderId, row.id)))
    .orderBy(orderItems.dishId);
  const status = deliveryStatus(row, now);
  return {
    order_id: row.id, status, total: row.totalPaise / 100, placed_at: row.placedAt.toISOString(), eta: row.etaMinutes,
    cancellable: status === "PLACED" || status === "ACCEPTED",
    items: items.map((line) => ({
      dish_id: line.dishId, name: line.name, quantity: line.quantity,
      unit_price: line.unitPaise / 100, subtotal: line.unitPaise * line.quantity / 100,
    })),
  };
}

export function trackOrder(db: Database, ownerId: string, id: string, clock: Clock = databaseNow) {
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(owned(ownerId, id));
    if (!order) throw missing();
    return receipt(tx, order, await clock(tx));
  }, readOnly);
}

export function cancelOrder(db: Database, principal: McpPrincipal, id: string, clock: Clock = databaseNow) {
  return db.transaction(async (tx) => {
    if (!await liveCredential(tx, principal)) throw missing();
    const scope = owned(principal.ownerId, id);
    const [order] = await tx.select().from(orders).where(scope).for("update");
    if (!order) throw missing();
    const now = await clock(tx);
    const status = deliveryStatus(order, now);
    if (status === "CANCELLED") return receipt(tx, order, now);
    if (status !== "PLACED" && status !== "ACCEPTED") {
      throw new CommerceError("TOO_LATE", "This order has entered preparation and can no longer be cancelled.", false, { status });
    }
    const cancelledAt = now < order.placedAt ? order.placedAt : now;
    await tx.update(orders).set({ cancelledAt }).where(scope);
    return receipt(tx, { ...order, cancelledAt }, now);
  });
}

export function listOrders(db: Database, ownerId: string, cursor?: string) {
  return db.transaction(async (tx) => {
    const [boundary] = cursor ? await tx.select().from(orders).where(owned(ownerId, cursor)) : [];
    if (cursor && !boundary) throw missing();
    const rows = await tx.select().from(orders).where(and(eq(orders.ownerId, ownerId), boundary ? or(
      lt(orders.placedAt, boundary.placedAt), and(eq(orders.placedAt, boundary.placedAt), lt(orders.id, boundary.id)),
    ) : undefined)).orderBy(desc(orders.placedAt), desc(orders.id)).limit(21);
    const now = await databaseNow(tx);
    return { orders: rows.slice(0, 20).map((row) => summary(row, now)), next_cursor: rows.length > 20 ? rows[19].id : null };
  }, readOnly);
}

export async function readOrderTitle(db: Database, ownerId: string, id: string) {
  const [row] = await db.select({ restaurantName: orders.restaurantName }).from(orders).where(owned(ownerId, id));
  return row?.restaurantName ?? null;
}
