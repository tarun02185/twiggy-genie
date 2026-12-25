import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { eq, inArray, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mutateCart, viewCart } from "../../../src/commerce/cart";
import { decideReview, genieReviewId, placeOrder, previewOrder } from "../../../src/commerce/checkout";
import { cartTools } from "../../../src/contracts/cart";
import { getDatabase } from "../../../src/db/client";
import { orders, previews } from "../../../src/db/schema";
import * as history from "../../../src/memory/history";
import { issueDiscoveryCredential, issuePlacementCredential, resolveDiscoveryPrincipal } from "../../../src/server/credentials";
import { createPersonalToken, revokePersonalToken } from "../../../src/server/personal-tokens";
import { testDatabaseUrl } from "../database";
import { scenarioServer } from "../conversation/http";
import { deliver, genieToken, identity, resetSignupWindow, search } from "./support";

vi.mock("../../../src/memory/history", async (original) => {
  const actual = await original<typeof import("../../../src/memory/history")>();
  return { ...actual, loadDeliveredHistory: vi.fn(actual.loadDeliveredHistory) };
});
const historyReads = vi.mocked(history.loadDeliveredHistory);

const at = (time: string) => `2026-12-23T${time}:00+05:30`;
const profile = { city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: null };
const broad = { filters: {}, group: "dish" as const, limit: 25 };
const restaurantsOnly = { filters: {}, limit: 25 };
const rank = (ids: string[], id: string) => (ids.includes(id) ? ids.indexOf(id) : Number.POSITIVE_INFINITY);

// Revised P07.6 policy: signed-in Genie and personal MCP tokens are the same customer's
// channels and share one owner-scoped preference history. Evaluation stays on P07.5.
describe.skipIf(!testDatabaseUrl)("P07.6 cross-channel personalization over MCP (R22-R30)", { timeout: 120_000 }, () => {
  let http: Awaited<ReturnType<typeof scenarioServer>>;
  let seeded = false;
  const flags = (memory: boolean, time: boolean, clock = at("13:00")) => {
    vi.stubEnv("ENABLE_MEMORY", String(memory));
    vi.stubEnv("ENABLE_TIME_HINTS", String(time));
    vi.stubEnv("TWIGGY_TEST_CLOCK", clock);
  };
  const customer = async () => {
    const owner = await http.web(profile);
    const me = await identity(owner.email);
    return { ...me, roomId: owner.id, db: getDatabase() };
  };
  type Customer = Awaited<ReturnType<typeof customer>>;
  const personal = async (me: Customer, label = "Recommendation client") => createPersonalToken({ db: me.db, ownerId: me.ownerId, sessionId: me.sessionId } as never, label);

  /** Move a real order past the 150-second delivery point (test database only). */
  async function delivered(orderId: string) {
    const db = getDatabase();
    const [order] = await db.select({ previewId: orders.previewId }).from(orders).where(eq(orders.id, orderId));
    await db.update(orders).set({ placedAt: sql`placed_at - interval '10 minutes'` }).where(eq(orders.id, orderId));
    if (order?.previewId) await db.update(previews).set({ createdAt: sql`created_at - interval '10 minutes'`, expiresAt: sql`expires_at - interval '10 minutes'` })
      .where(eq(previews.id, order.previewId));
  }

  async function approve(me: Customer, id: string, stage: number) {
    const issued = await decideReview(me, id, stage);
    return decideReview(me, id, stage, { nonce: issued.stage_nonce!, value: "approve" });
  }

  /** A real order through the personal-token checkout: preview, browser approval, place. */
  async function orderThroughPersonal(me: Customer, dishId: string) {
    const issued = await personal(me, "Ordering client");
    const principal = (await resolveDiscoveryPrincipal(me.db, issued.token))!;
    await mutateCart(me.db, principal, { name: "add_to_cart", args: cartTools.add_to_cart.input.parse({ dish_id: dishId, quantity: 1, replace_cart: true }) });
    const preview = await previewOrder(me.db, principal, { filters: {} });
    await approve(me, new URL(preview.approval_url!).pathname.split("/").at(-1)!, 1);
    const result = await placeOrder(me.db, principal, { confirmation_id: preview.confirmation_id });
    if (!("order" in result) || !result.order) throw new Error("Expected a personal order.");
    await delivered(result.order.order_id);
    return result.order.order_id;
  }

  /** A real order through the signed-in Genie checkout: room-bound preview, review approval, placement credential. */
  async function orderThroughGenie(me: Customer, dishId: string) {
    const bearer = (await issueDiscoveryCredential(me.db, me.ownerId, me.sessionId, me.roomId))!;
    const principal = (await resolveDiscoveryPrincipal(me.db, bearer))!;
    const current = await viewCart(me.db, me.ownerId);
    const cart = await mutateCart(me.db, principal, { name: "add_to_cart", args: cartTools.add_to_cart.input.parse({
      dish_id: dishId, quantity: 1, replace_cart: true, expected_version: current.version, request_id: randomUUID(),
    }) });
    const preview = await previewOrder(me.db, principal, { expected_version: (cart as { version: number }).version, filters: {} });
    const id = await genieReviewId(me, preview.confirmation_id);
    await approve(me, id, 1);
    const credential = (await issuePlacementCredential(me.db, me.ownerId, me.sessionId, id))!;
    const scoped = (await resolveDiscoveryPrincipal(me.db, credential.token))!;
    const result = await placeOrder(me.db, scoped, { confirmation_id: preview.confirmation_id });
    if (!("order" in result) || !result.order) throw new Error("Expected a Genie order.");
    await delivered(result.order.order_id);
    return result.order.order_id;
  }

  beforeAll(async () => {
    http = await scenarioServer();
    seeded = Boolean(await getDatabase().query.dishes.findFirst({ where: (d, { eq }) => eq(d.id, "D1815") }));
  });
  beforeEach(async () => { historyReads.mockClear(); await resetSignupWindow(); });
  afterAll(async () => { await http?.close(); });

  it("bounds welcome history to ranking and reorder reads for this owner only", async () => {
    for (const memory of [false, true]) {
      flags(memory, true);
      const owner = await http.web(profile);
      const { ownerId } = await identity(owner.email);
      historyReads.mockClear();
      const welcome = await owner.send("Suggestions for you", { selection: { kind: "welcome", ref: "start" } });
      expect(welcome.last.status).toBe("complete");
      const owners = historyReads.mock.calls.map(([, id]) => id);
      if (memory) {
        expect(owners.length).toBeGreaterThan(0);
        expect(owners.length).toBeLessThanOrEqual(2);
        expect(new Set(owners)).toEqual(new Set([ownerId]));
      } else expect(owners).toEqual([]);
    }
  });

  it("gives one owner the same ranking through Genie and a personal token (R22)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const me = await customer();
    for (const seconds of [600, 1_200]) await deliver(me.ownerId, ["D1815"], seconds);
    const token = (await personal(me)).token;
    for (const args of [broad, { ...broad, offset: 10, limit: 10 }, restaurantsOnly, { filters: { query: "paneer" }, group: "dish" as const, limit: 25 }, { filters: { query: "dosa", max_price: 300 }, limit: 10 }]) {
      const viaGenie = await search(http.origin, await genieToken(me), args);
      const viaPersonal = await search(http.origin, token, args);
      expect(viaPersonal.ids).toEqual(viaGenie.ids);
      expect(viaPersonal.output.data!.next_offset).toBe(viaGenie.output.data!.next_offset);
      expect(viaPersonal.output.data!.matching).toBe(viaGenie.output.data!.matching);
      expect(viaPersonal.reasons).toBeUndefined();
    }
    expect((await search(http.origin, await genieToken(me), broad)).reasons).toBeDefined();
  });

  it("learns from Genie orders in personal MCP results (R23) and from personal MCP orders in Genie results (R24)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, false);
    const viaGenie = await customer();
    const token = (await personal(viaGenie)).token;
    const coldPersonal = (await search(http.origin, token, broad)).ids;
    for (let index = 0; index < 2; index++) await orderThroughGenie(viaGenie, "D1815");
    const warmPersonal = (await search(http.origin, token, broad)).ids;
    expect(warmPersonal).not.toEqual(coldPersonal);
    expect(rank(warmPersonal, "D1815")).toBeLessThan(rank(coldPersonal, "D1815"));

    const viaPersonal = await customer();
    const coldGenie = await search(http.origin, await genieToken(viaPersonal), broad);
    for (let index = 0; index < 2; index++) await orderThroughPersonal(viaPersonal, "D1815");
    const warmGenie = await search(http.origin, await genieToken(viaPersonal), broad);
    expect(warmGenie.ids).not.toEqual(coldGenie.ids);
    expect(rank(warmGenie.ids, "D1815")).toBeLessThan(rank(coldGenie.ids, "D1815"));
    expect(Object.values(warmGenie.reasons ?? {}).some((reason) => reason.code === "affinity")).toBe(true);
    // Both channels now agree for each owner.
    expect((await search(http.origin, (await personal(viaPersonal)).token, broad)).ids).toEqual(warmGenie.ids);
  });

  it("shares history across one owner's personal tokens and stops a revoked token at once (R25)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("19:30"));
    const me = await customer();
    for (const seconds of [600, 1_200, 1_800]) await deliver(me.ownerId, ["D1815"], seconds);
    const first = await personal(me, "Claude");
    const second = await personal(me, "Another assistant");
    const one = await search(http.origin, first.token, broad);
    const two = await search(http.origin, second.token, broad);
    expect(two.ids).toEqual(one.ids);
    expect(one.ids[0]).toBe("D1815");
    await revokePersonalToken({ db: me.db, ownerId: me.ownerId, sessionId: me.sessionId } as never, first.id);
    await expect(search(http.origin, first.token, broad)).rejects.toThrow();
    expect((await search(http.origin, second.token, broad)).ids).toEqual(one.ids);
    const kept = await getDatabase().select({ id: orders.id }).from(orders).where(eq(orders.ownerId, me.ownerId));
    expect(kept).toHaveLength(3);
  });

  it("personalizes two owners with identical profiles independently (R26)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, false);
    const paneer = await customer();
    const dosa = await customer();
    const fresh = await customer();
    for (const seconds of [600, 1_200, 1_800]) {
      await deliver(paneer.ownerId, ["D1815"], seconds);
      await deliver(dosa.ownerId, ["D2114"], seconds);
    }
    const cold = (await search(http.origin, (await personal(fresh)).token, broad)).ids;
    for (const channel of ["genie", "personal"] as const) {
      const bearer = async (me: Customer) => channel === "genie" ? genieToken(me) : (await personal(me)).token;
      const a = (await search(http.origin, await bearer(paneer), broad)).ids;
      const b = (await search(http.origin, await bearer(dosa), broad)).ids;
      expect(a).not.toEqual(b);
      expect(a[0]).toBe("D1815");
      expect(b[0]).toBe("D2114");
      expect(rank(b, "D1815")).toBeGreaterThan(0);
      // An owner without history sees neither owner's evidence.
      expect((await search(http.origin, await bearer(fresh), broad)).ids).toEqual(cold);
    }
  });

  it("keeps evaluation credentials on P07.5 across clocks, flags and their own orders (R27)", async ({ skip }) => {
    if (!seeded) skip();
    const evaluation = await http.owner("Bengaluru", "veg", ["peanut"]);
    const principal = (await resolveDiscoveryPrincipal(getDatabase(), evaluation.bearer))!;
    const capture = async () => Promise.all([broad, { ...broad, offset: 10, limit: 10 }, restaurantsOnly].map(async (args) => {
      const found = await search(http.origin, evaluation.bearer, args);
      return { ids: found.ids, next: found.output.data!.next_offset, matching: found.output.data!.matching, reasons: found.reasons };
    }));
    flags(false, false);
    const baseline = await capture();
    for (const seconds of [600, 1_200, 1_800]) await deliver(principal.ownerId, ["D1815"], seconds);
    for (const [memory, time, clock] of [[true, true, at("10:30")], [true, true, at("13:00")], [true, true, at("17:00")], [true, false, at("19:30")], [false, true, at("23:30")]] as const) {
      flags(memory, time, clock);
      expect(await capture()).toEqual(baseline);
    }
    expect(baseline.every((entry) => entry.reasons === undefined)).toBe(true);
    expect(historyReads).not.toHaveBeenCalled();
  });

  it("returns personal results with no private metadata, history, vectors or scores (R28)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const me = await customer();
    const orderIds = [await deliver(me.ownerId, ["D1815"], 600), await deliver(me.ownerId, ["D1815"], 1_200)];
    const token = (await personal(me)).token;
    for (const mode of ["auto", "legacy"] as const) {
      const client = new Client({ name: "r28", version: "0" }, { versionNegotiation: { mode } });
      await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", http.origin), { requestInit: { headers: { Authorization: "Bearer " + token } } }));
      for (const args of [broad, restaurantsOnly]) {
        const raw = await client.callTool({ name: "search_restaurants", arguments: args });
        expect(raw.isError).toBeFalsy();
        expect(Object.keys(raw._meta ?? {}).filter((key) => key !== "io.modelcontextprotocol/serverInfo")).toEqual([]);
        const data = (raw.structuredContent as { data: Record<string, unknown> }).data;
        expect(Object.keys(data).sort()).toEqual(["matches", "matching", "next_offset"]);
        for (const offer of data.matches as Record<string, Record<string, unknown>>[]) {
          expect(Object.keys(offer).sort()).toEqual(["best", "restaurant"]);
          expect(Object.keys(offer.best).sort()).toEqual(["allergens", "dish_id", "eta", "jain_friendly", "name", "prep_minutes", "price", "rating", "spice_level", "veg_type"]);
        }
        const text = JSON.stringify(raw);
        for (const forbidden of ["twiggy.genie/reasons", "affinity", "familiarity", "affordability", "score", "vector", "taste", "history", "ordered", ...orderIds]) {
          expect(text).not.toContain(forbidden);
        }
      }
      await client.close();
    }
  });

  it("personalizes the default restaurant grouping with one eligible result per restaurant (R29)", async ({ skip }) => {
    if (!seeded) skip();
    const me = await customer();
    const token = (await personal(me)).token;
    flags(false, false);
    const baseline = await search(http.origin, token, restaurantsOnly);
    const baselineQuery = await search(http.origin, token, { filters: { query: "dosa" }, limit: 25 });
    for (const seconds of [600, 1_200, 1_800, 2_400, 3_000]) await deliver(me.ownerId, ["D1815"], seconds);
    flags(true, true, at("19:30"));
    const personalized = await search(http.origin, token, restaurantsOnly);
    const restaurantIds = personalized.output.data!.matches.map((offer) => offer.restaurant.restaurant_id);
    expect(new Set(restaurantIds).size).toBe(restaurantIds.length);
    expect(personalized.output.data!.matching).toBe(baseline.output.data!.matching);
    expect(new Set(restaurantIds)).toEqual(new Set(baseline.output.data!.matches.map((offer) => offer.restaurant.restaurant_id)));
    expect(personalized.ids).not.toEqual(baseline.ids);
    // The restaurant the customer orders from leads, represented by the dish they order.
    expect(personalized.output.data!.matches[0]).toMatchObject({ restaurant: { restaurant_id: "R073" }, best: { dish_id: "D1815" } });
    expect(personalized.output.data!.matches.every((offer) => offer.restaurant.is_open && offer.best.veg_type === "veg" && !offer.best.allergens.includes("peanut"))).toBe(true);
    // Pages keep the same contract and never repeat a restaurant.
    const first = await search(http.origin, token, { filters: {}, limit: 5 });
    const second = await search(http.origin, token, { filters: {}, limit: 5, offset: first.output.data!.next_offset! });
    expect(first.output.data!.next_offset).toBe(5);
    expect([...first.ids, ...second.ids]).toEqual(personalized.ids.slice(0, 10));
    // Query relevance still leads: restaurants with a dosa dish come before the rest.
    const query = await search(http.origin, token, { filters: { query: "dosa" }, limit: 25 });
    expect(query.output.data!.matching).toBe(baselineQuery.output.data!.matching);
    const named = query.output.data!.matches.map((offer) => /dosa/i.test(offer.best.name));
    expect(named.indexOf(false) === -1 || named.slice(named.indexOf(false)).every((value) => !value)).toBe(true);
    expect(named[0]).toBe(true);
  });

  it("follows each feature switch identically for Genie and personal tokens, with no history SQL when memory is off (R30)", async ({ skip }) => {
    if (!seeded) skip();
    // Count the history statement itself at the PostgreSQL driver, not only the reader function.
    let historySql = 0;
    const query = pg.Client.prototype.query;
    pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
      const text = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string } | undefined)?.text ?? "";
      if (/with clock as materialized/i.test(text)) historySql++;
      return (query as (...input: unknown[]) => unknown).apply(this, args);
    } as never;
    const counted = async <T>(run: () => Promise<T>) => { const before = historySql; const value = await run(); return { value, reads: historySql - before }; };
    try {
      for (const channel of ["genie", "personal"] as const) {
        const me = await customer();
        const bearer = async () => channel === "genie" ? genieToken(me) : (await personal(me)).token;
        const evaluation = await http.owner("Bengaluru", "veg", ["peanut"]);
        const evalPrincipal = (await resolveDiscoveryPrincipal(getDatabase(), evaluation.bearer))!;
        for (const seconds of [600, 1_200, 1_800]) await deliver(evalPrincipal.ownerId, ["D1815"], seconds);
        const run = async () => counted(async () => (await search(http.origin, await bearer(), broad)).ids);
        const evalRun = async () => counted(async () => (await search(http.origin, evaluation.bearer, broad)).ids);

        // Both off: P07.5 at any clock, no history statement.
        flags(false, false, at("10:30"));
        const p075 = (await evalRun()).value;
        for (const clock of [at("10:30"), at("17:00")]) {
          flags(false, false, clock);
          const off = await run();
          expect(off.value).toEqual(p075);
          expect(off.reads).toBe(0);
        }

        // Time only: the clock reorders; never a history statement, with or without history.
        flags(false, true, at("10:30"));
        const morning = await run();
        flags(false, true, at("17:00"));
        const evening = await run();
        expect(morning.value).not.toEqual(evening.value);
        expect(morning.reads + evening.reads).toBe(0);
        for (const seconds of [600, 1_200, 1_800]) await deliver(me.ownerId, ["D1815"], seconds);
        const timeWithHistory = await run();
        expect(timeWithHistory.value).toEqual(evening.value);
        expect(timeWithHistory.reads).toBe(0);

        // Memory only: history reorders, one statement per search; the clock does not.
        flags(true, false, at("10:30"));
        const remembered = await run();
        flags(true, false, at("17:00"));
        const rememberedLater = await run();
        expect(rememberedLater.value).toEqual(remembered.value);
        expect(remembered.value).not.toEqual(p075);
        expect(remembered.value[0]).toBe("D1815");
        expect([remembered.reads, rememberedLater.reads]).toEqual([1, 1]);

        // Both on: history and clock together.
        flags(true, true, at("17:00"));
        const both = await run();
        expect(both.value).not.toEqual(evening.value);
        expect(both.reads).toBe(1);

        // Evaluation stays isolated in every combination, despite its own delivered orders.
        for (const [memory, time] of [[false, false], [false, true], [true, false], [true, true]] as const) {
          flags(memory, time, at("17:00"));
          const isolated = await evalRun();
          expect(isolated.value).toEqual(p075);
          expect(isolated.reads).toBe(0);
        }

        // Rollback: both off restores P07.5 even with history present.
        flags(false, false, at("13:00"));
        const rolledBack = await run();
        expect(rolledBack.value).toEqual(p075);
        expect(rolledBack.reads).toBe(0);
        await getDatabase().delete(orders).where(inArray(orders.ownerId, [me.ownerId, evalPrincipal.ownerId]));
      }
    } finally {
      pg.Client.prototype.query = query;
    }
  });
});
