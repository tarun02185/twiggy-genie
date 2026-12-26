import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDatabase } from "../../../src/db/client";
import { conversations, dishes, restaurants } from "../../../src/db/schema";
import { openDiscoveryClient } from "../../../src/mcp/client";
import { readOrderStream, type StreamEvent, type StreamOutcome } from "../../../src/lib/order-stream";
import { scenarioServer } from "../conversation/http";
import { deliver, genieToken, identity, removeOrders, resetSignupWindow } from "../recommend/support";
import { testDatabaseUrl } from "../database";
import { eq } from "drizzle-orm";

// P07.8: the real A10 route over HTTP, reading through the real MCP endpoint.
// Order timing is set by backdating placed_at against the database clock (test database only).
describe.skipIf(!testDatabaseUrl)("P07.8 live order tracking over SSE", { timeout: 90_000 }, () => {
  let http: Awaited<ReturnType<typeof scenarioServer>>;
  const owners: string[] = [];

  // CI migrates an empty database. Tracking only needs one real order line.
  const restaurantId = "R965";
  const dishId = "D9651";
  let installed = false;
  beforeAll(async () => {
    http = await scenarioServer();
    await getDatabase().transaction(async (tx) => {
      await tx.insert(restaurants).values({
        id: restaurantId, city: "Bengaluru", name: "Stream Test Kitchen", cuisine: "South Indian",
        description: "", lat: 12.97, lng: 77.59, rating: 4, isOpen: true, openHours: "", priceBand: 1,
      });
      await tx.insert(dishes).values({
        id: dishId, restaurantId, name: "Tracking Dosa", vegType: "veg", jainFriendly: false,
        pricePaise: 10000, spiceLevel: 0, allergens: [], prepMinutes: 10, rating: 4,
      });
    });
    installed = true;
  });
  beforeEach(async () => {
    await resetSignupWindow();
    vi.stubEnv("ENABLE_TRACKING_STREAM", "1");
  });
  afterAll(async () => {
    try {
      for (const owner of owners) await removeOrders(owner);
      if (installed) {
        await getDatabase().delete(dishes).where(eq(dishes.id, dishId));
        await getDatabase().delete(restaurants).where(eq(restaurants.id, restaurantId));
      }
    } finally {
      await http?.close();
    }
  });

  async function customer() {
    const web = await http.web({ city: "Bengaluru", diet: "veg", allergens: [], budget: null });
    const me = await identity(web.email);
    owners.push(me.ownerId);
    return { ...web, ...me };
  }

  function open(cookie: string | null, orderId: string, lastEventId?: string) {
    const abort = new AbortController();
    const events: StreamEvent[] = [];
    let outcome: StreamOutcome | null = null;
    const response = fetch(`${http.origin}/api/orders/${orderId}/events`, {
      headers: { ...(cookie && { Cookie: cookie }), ...(lastEventId && { "Last-Event-ID": lastEventId }) }, signal: abort.signal,
    });
    const reading = response.then(async (reply) => {
      if (reply.ok) outcome = await readOrderStream(reply, (event) => events.push(event));
    }).catch(() => undefined);
    const until = async (check: () => boolean, ms = 8_000) => {
      const stop = Date.now() + ms;
      while (!check()) {
        if (Date.now() > stop) throw new Error("Timed out: " + JSON.stringify(events));
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    const statuses = () => events.flatMap((event) => event.name === "status" ? [event.data.status] : []);
    return { response, events, statuses, until, outcome: () => outcome, reading, close: () => abort.abort() };
  }

  it("delivers transitions over a real SSE connection without any customer message", async () => {
    const me = await customer();
    const order = await deliver(me.ownerId, [dishId], 13);
    const stream = open(me.cookie, order);
    expect((await stream.response).headers.get("content-type")).toContain("text/event-stream");
    await stream.until(() => stream.statuses().includes("ACCEPTED"));
    stream.close();
    expect(stream.statuses()).toEqual(["PLACED", "ACCEPTED"]);
    const first = stream.events[0];
    expect(first).toMatchObject({ name: "status", id: `${order}:PLACED` });
    if (first.name !== "status") throw new Error("Expected a status event.");
    expect(Object.keys(first.data).sort()).toEqual(["cancellable", "checked_at", "order_id", "placed_at", "status"]);
    expect(first.data).toMatchObject({ order_id: order, cancellable: true });
    // Background tracking never writes to the conversation.
    const [room] = await getDatabase().select({ revision: conversations.revision }).from(conversations).where(eq(conversations.id, me.id));
    expect(room.revision).toBe(0);
  });

  it("catches a cancellation made through another client at 20 seconds", async () => {
    const me = await customer();
    const order = await deliver(me.ownerId, [dishId], 19);
    const stream = open(me.cookie, order);
    await stream.until(() => stream.statuses().includes("ACCEPTED"));
    const client = await openDiscoveryClient(new URL("/mcp", http.origin), await genieToken(me));
    let cancelledAt = 0;
    try {
      expect((await client.call("cancel_order", { order_id: order })).data).toMatchObject({ status: "CANCELLED" });
      cancelledAt = Date.now();
    } finally {
      await client.close();
    }
    await stream.until(() => stream.outcome() === "terminal", 8_000);
    expect(Date.now() - cancelledAt).toBeLessThan(6_500);
    expect(stream.statuses()).toEqual(["ACCEPTED", "CANCELLED"]);
  });

  it("settles a cancellation racing the 45-second boundary on the state the server committed", async () => {
    const me = await customer();
    const order = await deliver(me.ownerId, [dishId], 44.6);
    const stream = open(me.cookie, order);
    const cancel = await fetch(`${http.origin}/api/orders/${order}/action`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: http.origin, Cookie: me.cookie },
      body: JSON.stringify({ action: "cancel", confirmed: true }),
    });
    const result = await cancel.json() as { data?: { status: string }; error?: { code: string } };
    const final = cancel.ok ? "CANCELLED" : "PREPARING";
    if (!cancel.ok) expect(result.error?.code).toBe("TOO_LATE");
    await stream.until(() => stream.statuses().includes(final), 8_000);
    stream.close();
    // The stream never shows a state that contradicts the committed result.
    expect(stream.statuses()).not.toContain(cancel.ok ? "PREPARING" : "CANCELLED");
  });

  it("resumes after reload or delivery, and confirms instead of replaying a held state", async () => {
    const me = await customer();
    const preparing = await deliver(me.ownerId, [dishId], 60);
    const reload = open(me.cookie, preparing);
    await reload.until(() => reload.statuses().length > 0);
    reload.close();
    expect(reload.events[0]).toMatchObject({ name: "status", data: { status: "PREPARING", cancellable: false } });

    const delivered = await deliver(me.ownerId, [dishId], 200);
    const after = open(me.cookie, delivered);
    await after.until(() => after.outcome() === "terminal");
    expect(after.statuses()).toEqual(["DELIVERED"]);
    const replay = open(me.cookie, delivered, `${delivered}:DELIVERED`);
    await replay.until(() => replay.outcome() === "terminal");
    expect(replay.statuses()).toEqual([]);
    expect(replay.events[0]).toMatchObject({ name: "verified", data: { order_id: delivered } });
    // A Last-Event-ID naming another order is ignored, not trusted.
    const forged = open(me.cookie, delivered, `${preparing}:CANCELLED`);
    await forged.until(() => forged.outcome() === "terminal");
    expect(forged.statuses()).toEqual(["DELIVERED"]);
  });

  it("keeps two orders on one account apart", async () => {
    const me = await customer();
    const [early, late] = [await deliver(me.ownerId, [dishId], 5), await deliver(me.ownerId, [dishId], 100)];
    const one = open(me.cookie, early);
    const two = open(me.cookie, late);
    await one.until(() => one.statuses().length > 0);
    await two.until(() => two.statuses().length > 0);
    one.close();
    two.close();
    const ids = (events: StreamEvent[]) => new Set(events.flatMap((event) => event.name === "end" ? [] : [event.data.order_id]));
    expect(ids(one.events)).toEqual(new Set([early]));
    expect(ids(two.events)).toEqual(new Set([late]));
    expect(one.statuses()[0]).toBe("PLACED");
    expect(two.statuses()[0]).toBe("OUT_FOR_DELIVERY");
  });

  it("rejects foreign, unknown and unauthenticated requests uniformly", async () => {
    const me = await customer();
    const other = await customer();
    const theirs = await deliver(other.ownerId, [dishId], 5);
    const foreign = await (await open(me.cookie, theirs).response);
    const unknown = await (await open(me.cookie, randomUUID()).response);
    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await foreign.json()).toEqual(await unknown.json());
    expect((await open(me.cookie, "not-an-order").response).status).toBe(404);
    expect((await open(null, theirs).response).status).toBe(401);
  });

  it("ends access after logout", async () => {
    const me = await customer();
    const order = await deliver(me.ownerId, [dishId], 5);
    expect((await open(me.cookie, order).response).status).toBe(200);
    const out = await fetch(`${http.origin}/api/auth/sign-out`, { method: "POST", headers: { "Content-Type": "application/json", Origin: http.origin, Cookie: me.cookie }, body: "{}" });
    expect(out.status).toBe(200);
    expect((await open(me.cookie, order).response).status).toBe(401);
  });

  it("keeps manual tracking when streaming is disabled", async () => {
    vi.stubEnv("ENABLE_TRACKING_STREAM", "");
    const me = await customer();
    const order = await deliver(me.ownerId, [dishId], 20);
    expect((await open(me.cookie, order).response).status).toBe(404);
    const tracked = await fetch(`${http.origin}/api/orders/${order}/action`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: http.origin, Cookie: me.cookie },
      body: JSON.stringify({ action: "track" }),
    });
    expect(await tracked.json()).toMatchObject({ ok: true, data: { order_id: order, status: "ACCEPTED", cancellable: true } });
  });
});
