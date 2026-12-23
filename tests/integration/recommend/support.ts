import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDatabase } from "../../../src/db/client";
import { dishes, orderItems, orders, previews, profiles, restaurants, session, user } from "../../../src/db/schema";
import { issueDiscoveryCredential } from "../../../src/server/credentials";
import { createPersonalToken } from "../../../src/server/personal-tokens";
import { openDiscoveryClient, type ToolInput } from "../../../src/mcp/client";

// Synthetic history for isolated test identities in the separate *_test database only.
// Never used against development or production data.

export async function identity(email: string) {
  const db = getDatabase();
  const [row] = await db.select({ ownerId: profiles.id, sessionId: session.id }).from(user)
    .innerJoin(profiles, eq(profiles.authUserId, user.id)).innerJoin(session, eq(session.userId, user.id))
    .where(eq(user.email, email));
  return row;
}

export async function genieToken(owner: { ownerId: string; sessionId: string }) {
  const token = await issueDiscoveryCredential(getDatabase(), owner.ownerId, owner.sessionId);
  if (!token) throw new Error("No Genie credential");
  return token;
}

export async function personalToken(owner: { ownerId: string; sessionId: string }) {
  return (await createPersonalToken({ db: getDatabase(), ownerId: owner.ownerId, sessionId: owner.sessionId } as never, "recommendation test")).token;
}

/** Insert a placed order for test owners, placed `secondsAgo` before the database clock. */
export async function deliver(ownerId: string, dishIds: string[], secondsAgo: number, options: { cancelled?: boolean } = {}) {
  const db = getDatabase();
  const lines = await db.select({ id: dishes.id, name: dishes.name, price: dishes.pricePaise, restaurantId: dishes.restaurantId, restaurant: restaurants.name })
    .from(dishes).innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId)).where(inArray(dishes.id, dishIds));
  // One database instant for every timestamp, so the preview expiry check holds exactly.
  const { rows } = await db.execute<{ at: string }>(sql`select (clock_timestamp() - make_interval(secs => ${secondsAgo}))::text as at`);
  const placedAt = sql`${rows[0].at}::timestamptz`;
  const [preview] = await db.insert(previews).values({
    ownerId, tokenDigest: randomBytes(32), mode: "personal", binding: "test:" + randomUUID(), cartVersion: 0, profileRevision: 0,
    snapshot: {} as never, required: 1, approved: 1, status: "consumed", createdAt: placedAt as never,
    expiresAt: sql`${rows[0].at}::timestamptz + interval '5 minutes'` as never, consumedAt: placedAt as never,
  }).returning({ id: previews.id });
  const [order] = await db.insert(orders).values({
    ownerId, previewId: preview.id, restaurantId: lines[0].restaurantId, restaurantName: lines[0].restaurant, addressSnapshot: { address: "Test" } as never,
    totalPaise: lines.reduce((sum, line) => sum + line.price, 0), etaMinutes: 30, placedAt: placedAt as never,
    cancelledAt: options.cancelled ? placedAt as never : null,
  }).returning({ id: orders.id });
  await db.insert(orderItems).values(lines.map((line) => ({ ownerId, orderId: order.id, dishId: line.id, name: line.name, unitPaise: line.price, quantity: 10, metadata: {} })));
  return order.id;
}

/** Test-database only: clear the per-minute sign-up window so a suite can create many isolated identities. */
export async function resetSignupWindow() {
  await getDatabase().execute(sql`delete from rate_windows where bucket like '/api/auth/%'`);
}

export async function removeOrders(ownerId: string) {
  const db = getDatabase();
  await db.delete(orders).where(eq(orders.ownerId, ownerId));
  await db.delete(previews).where(and(eq(previews.ownerId, ownerId), eq(previews.mode, "personal")));
}

/** One search over the real HTTP MCP endpoint, keeping the raw result metadata. */
export async function search(origin: string, bearer: string, args: ToolInput<"search_restaurants">, mode: "auto" | "legacy" = "auto") {
  const client = await openDiscoveryClient(new URL("/mcp", origin), bearer, { mode });
  try {
    const { output, meta } = await client.detailed("search_restaurants", args);
    const reasons = (meta as Record<string, unknown> | undefined)?.["twiggy.genie/reasons"] as Record<string, { code: string }> | undefined;
    return { output, meta: meta as Record<string, unknown> | undefined, reasons, ids: output.data?.matches.map((offer) => offer.best.dish_id) ?? [], era: client.era };
  } finally {
    await client.close();
  }
}
