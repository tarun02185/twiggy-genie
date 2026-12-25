import { sql } from "drizzle-orm";
import { deliverySteps } from "../contracts/orders";
import type { Database } from "../db/client";

// Preference memory reads only the authenticated owner's own delivered orders.
// Delivery follows the same database clock and simulator thresholds as tracking,
// so an order counts from 150 seconds after placement with no tracking visit.
// Cancelled orders, pending deliveries, carts and browsing never count.

export type DeliveredLine = { dishId: string; name: string; spice: number };
export type DeliveredOrder = {
  orderId: string;
  restaurantId: string;
  cuisine: string;
  /** Fractional days since placement, from one database clock reading. */
  ageDays: number;
  lines: DeliveredLine[];
};

export const historyWindow = 10;
const deliveredAfter = deliverySteps.find((step) => step.status === "DELIVERED")!.seconds;

type Row = {
  order_id: string; restaurant_id: string; cuisine: string; age_seconds: number;
  dish_id: string; name: string; spice_level: number;
};

/**
 * The owner's most recent ten delivered orders, newest first (placement time, then
 * order ID). Orders are selected before their lines are joined, in one statement.
 */
export async function loadDeliveredHistory(db: Database, ownerId: string, asOf?: string): Promise<DeliveredOrder[]> {
  const result = await db.execute<Row>(sql`
    with clock as materialized (select ${asOf === undefined ? sql`clock_timestamp()` : sql`${asOf}::timestamptz`} as at),
    recent as (
      select o.id, o.restaurant_id, o.placed_at, extract(epoch from (clock.at - o.placed_at))::float8 as age_seconds
      from orders o cross join clock
      where o.owner_id = ${ownerId} and o.cancelled_at is null
        and o.placed_at <= clock.at - make_interval(secs => ${deliveredAfter})
      order by o.placed_at desc, o.id desc
      limit ${historyWindow}
    )
    select r.id as order_id, r.restaurant_id, rest.cuisine, r.age_seconds, i.dish_id, d.name, d.spice_level
    from recent r
    join restaurants rest on rest.id = r.restaurant_id
    join order_items i on i.owner_id = ${ownerId} and i.order_id = r.id
    join dishes d on d.id = i.dish_id
    order by r.placed_at desc, r.id desc, i.dish_id`);
  const orders: DeliveredOrder[] = [];
  for (const row of result.rows) {
    let order = orders.at(-1);
    if (!order || order.orderId !== row.order_id) {
      order = { orderId: row.order_id, restaurantId: row.restaurant_id, cuisine: row.cuisine, ageDays: Math.max(0, Number(row.age_seconds)) / 86_400, lines: [] };
      orders.push(order);
    }
    order.lines.push({ dishId: row.dish_id, name: row.name, spice: Number(row.spice_level) });
  }
  return orders;
}
