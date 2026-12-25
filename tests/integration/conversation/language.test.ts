import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as workflow from "../../../src/ai/discovery-workflow";
import { dishProfile } from "../../../src/commerce/dish-map";
import { getDatabase } from "../../../src/db/client";
import { cartItems, carts, dishes, restaurants } from "../../../src/db/schema";
import { testDatabaseUrl } from "../database";
import { resetSignupWindow } from "../recommend/support";
import { scenarioServer } from "./http";

vi.mock("../../../src/ai/discovery-workflow", async (original) => {
  const actual = await original<typeof import("../../../src/ai/discovery-workflow")>();
  return { ...actual, proposeIntent: vi.fn(actual.proposeIntent) };
});
const modelCalls = vi.mocked(workflow.proposeIntent);

// P07.7 over real HTTP: browser session, chat route, official MCP client and server, PostgreSQL.
// The model is the deterministic fixture; assertions read the authoritative cart and saved state.
// One synthetic restaurant (reserved IDs) gives a menu long enough to page.
const shopId = "R970";
const shop = "Lingo Test Kitchen";
const fixtureIds = Array.from({ length: 25 }, (_, index) => `D97${String(index).padStart(2, "0")}`);
const starts = (turn: { tool_summary: { name: string; phase: string }[] }) => turn.tool_summary.filter((tool) => tool.phase === "start").map((tool) => tool.name);
const writes = new Set(["add_to_cart", "update_cart_item", "remove_from_cart", "swap_cart_item", "preview_order", "place_order"]);

describe.skipIf(!testDatabaseUrl)("P07.7 English and Hinglish workflow", { timeout: 120_000 }, () => {
  let http: Awaited<ReturnType<typeof scenarioServer>>;
  let seeded = false;
  const searches: Record<string, unknown>[] = [];
  beforeAll(async () => {
    http = await scenarioServer(undefined, undefined, {
      request: (packet) => { if (packet.params.name === "search_restaurants") searches.push(packet.params.arguments ?? {}); },
    });
    const db = getDatabase();
    seeded = Boolean(await db.query.dishes.findFirst({ where: (d, { eq: equal }) => equal(d.id, "D0001") }));
    await db.insert(restaurants).values({ id: shopId, name: shop, city: "Chennai", cuisine: "South Indian", description: "",
      lat: 13.05, lng: 80.25, rating: 4.95, isOpen: true, openHours: "", priceBand: 1 }).onConflictDoNothing();
    await db.insert(dishes).values(fixtureIds.map((id, index) => ({
      id, restaurantId: shopId, name: `Lingo Curry ${String.fromCharCode(65 + index)}`, vegType: "veg" as const, jainFriendly: false,
      spiceLevel: index % 5, allergens: [], pricePaise: (110 + index * 3) * 100, prepMinutes: 10, rating: 4.95 - index * 0.01,
    }))).onConflictDoNothing();
  });
  beforeEach(async () => {
    // Each test signs up fresh customers; keep the shared per-minute sign-up window clear.
    await resetSignupWindow();
    modelCalls.mockClear();
    searches.length = 0;
    vi.stubEnv("ENABLE_HINGLISH", "1");
    vi.stubEnv("ENABLE_MEMORY", "");
    vi.stubEnv("ENABLE_TIME_HINTS", "");
    vi.stubEnv("LLM_MODEL", "fixture-discovery");
    vi.stubEnv("LLM_FALLBACK_PROVIDER", "");
  });
  afterAll(async () => {
    const db = getDatabase();
    await db.delete(cartItems).where(eq(cartItems.restaurantId, shopId));
    await db.delete(carts).where(eq(carts.restaurantId, shopId));
    await db.delete(dishes).where(inArray(dishes.id, fixtureIds));
    await db.delete(restaurants).where(eq(restaurants.id, shopId));
    await resetSignupWindow();
    await http?.close();
  });

  it("runs a Hinglish journey through the same commerce checks, with exact numbers and no model calls", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: [] });
    const list = await owner.send("dosa dikhao");
    expect(list.state.locale).toBe("hi-Latn");
    expect(list.last.assistant_text).toMatch(/^Yeh rahe /);
    const offers = list.last.result!.offers;
    expect(offers.length).toBeGreaterThan(2);
    const second = offers[1].best;

    const added = await owner.send("Do number wala add karo");
    expect(added.last.result?.cart?.items).toEqual([expect.objectContaining({ dish_id: second.dish_id, quantity: 1 })]);
    expect(added.last.assistant_text).toContain("add kar diya");

    const two = await owner.send("Do kar do");
    expect(two.last.result?.cart?.items).toEqual([expect.objectContaining({ dish_id: second.dish_id, quantity: 2 })]);
    const four = await owner.send("Do aur add karo");
    expect(four.last.result?.cart?.items).toEqual([expect.objectContaining({ quantity: 4 })]);

    const negated = await owner.send("Do mat karna");
    expect(starts(negated.last).some((name) => writes.has(name))).toBe(false);
    expect((await owner.cart("view")).data?.items).toEqual([expect.objectContaining({ quantity: 4 })]);
    expect(negated.last.assistant_text).toContain("quantity nahi badli");

    const corrected = await owner.send("Do nahi, teen kar do");
    expect(corrected.last.result?.cart?.items).toEqual([expect.objectContaining({ quantity: 3 })]);

    const view = await owner.send("Cart dikhao");
    expect(starts(view.last).every((name) => name === "view_cart")).toBe(true);
    expect(view.last.assistant_text).toBe(`Aapke cart mein 3 × ${second.name} hain (₹${(second.price * 3).toLocaleString("en-IN")}).`);

    // A failed condition leaves one quantity and the budget exactly as they were.
    const fourTotal = second.price * 4;
    const blocked = await owner.send(`Chaar kar do agar ${fourTotal - 1} ke andar hai`);
    expect(starts(blocked.last).some((name) => writes.has(name))).toBe(false);
    expect(blocked.last.assistant_text).toContain(`₹${fourTotal.toLocaleString("en-IN")} hoga`);
    expect(blocked.last.assistant_text).toContain("kuch nahi badla");
    expect(blocked.state.hard.max_total).toBeUndefined();
    expect((await owner.cart("view")).data).toMatchObject({ items: [{ quantity: 3 }], limit_inr: null });

    const allowed = await owner.send(`agar ${fourTotal} tak ho to chaar kar do`);
    expect(allowed.last.result?.cart?.items).toEqual([expect.objectContaining({ quantity: 4 })]);
    expect(allowed.state.hard.max_total).toBeUndefined();

    const assent = await owner.send("Haan, lekin quantity badal do");
    expect(assent.last.assistant_text).toBe("Kitni quantity chahiye? Jaise \"2 kar do\".");
    expect(assent.state.reviewId).toBeNull();
    expect(starts(assent.last)).toEqual([]);

    // A clear switch to English is honoured on the next reply.
    const milder = await owner.send("Show me something milder");
    expect(milder.state.locale).toBe("en");
    expect(milder.last.assistant_text).not.toMatch(/\b(?:hai|hain|kar)\b/);
    expect(modelCalls).not.toHaveBeenCalled();
  });

  it("runs the English journey with a blocked and an allowed conditional edit", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: [] });
    const list = await owner.send("Show dosa options");
    expect(modelCalls).toHaveBeenCalledTimes(1);
    const first = list.last.result!.offers[0].best;
    await owner.send("add the 1st one");
    const blocked = await owner.send(`Make it two if the total stays under ₹${first.price * 2}`);
    expect(blocked.last.assistant_text).toBe(`Two × ${first.name} would cost ₹${(first.price * 2).toLocaleString("en-IN")}, over the ₹${(first.price * 2 - 1).toLocaleString("en-IN")} limit in your condition, so I didn't change anything. Your cart has one ${first.name} (₹${first.price.toLocaleString("en-IN")}).`);
    expect(blocked.state.hard.max_total).toBeUndefined();
    expect(blocked.state.locale).toBe("en");
    const allowed = await owner.send(`make it two if the total is within ${first.price * 2}`);
    expect(allowed.last.result?.cart?.items).toEqual([expect.objectContaining({ dish_id: first.dish_id, quantity: 2 })]);
    expect(allowed.state.hard.max_total).toBeUndefined();
    // A model proposal to edit is refused while a condition in the words is unclear.
    const unclear = await owner.send("fixture set, make it two if it tastes good");
    expect(unclear.last.assistant_text).toMatch(/haven't changed your cart/);
    expect(starts(unclear.last).some((name) => writes.has(name))).toBe(false);
    expect((await owner.cart("view")).data?.items).toEqual([expect.objectContaining({ quantity: 2 })]);
  });

  it("asks which line when the target is missing, in the thread's language", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Chennai", diet: "veg", allergens: [] });
    await owner.send("Show me lingo curry");
    await owner.send("view the menu of the first one");
    await owner.send("add the 1st and 2nd");
    // A cart change from another thread clears the focused line in this one.
    const cart = (await owner.cart("view")).data!;
    expect(cart.items).toHaveLength(2);
    const headers = { "Content-Type": "application/json", Origin: http.origin, Cookie: owner.cookie };
    const other = await (await fetch(http.origin + "/api/conversations", { method: "POST", headers, body: "{}" })).json() as { id: string };
    const outside = await fetch(http.origin + "/api/cart/action", { method: "POST", headers, body: JSON.stringify({ conversation_id: other.id,
      client_id: crypto.randomUUID(), action: "set", args: { dish_id: cart.items[0].dish_id, quantity: 3, expected_version: cart.version } }) });
    expect(outside.status).toBe(200);
    const ask = await owner.send("Do kar do");
    expect(ask.last.assistant_text).toMatch(/^Kaunsi dish badlun — .+ ya .+\?$/);
    expect((await owner.cart("view")).data?.items.map((line) => line.quantity).sort()).toEqual([1, 3]);
    const empty = await http.web({ city: "Chennai", diet: "veg", allergens: [] });
    expect((await empty.send("teen kar do")).last.assistant_text).toBe("Aapka cart khaali hai. Kya add karun?");
  });

  it("keeps stable numbering after show more while resolving explicit newest-batch and menu references", async () => {
    const owner = await http.web({ city: "Chennai", diet: "veg", allergens: [] });
    const search = await owner.send("Show me lingo curry");
    expect(search.last.result?.offers[0].restaurant.restaurant_id).toBe(shopId);
    const menu = await owner.send("view the menu of the first one");
    expect(menu.last.result?.list).toMatchObject({ kind: "menu", restaurant_id: shopId, start: 1 });
    expect(starts(menu.last)).toEqual(["get_menu"]);
    const more = await owner.send("show more");
    expect(more.last.result?.list).toMatchObject({ start: 11 });
    const items = more.state.list!.items;
    expect(items).toHaveLength(20);

    const stable = await owner.send("add the 1st one");
    expect(stable.last.result?.cart?.items.map((line) => line.dish_id)).toEqual([items[0].id]);
    const newest = await owner.send("the first of the new ones");
    expect(newest.last.result?.cart?.items.map((line) => line.dish_id).sort()).toEqual([items[0].id, items[10].id].sort());
    const latest = await owner.send("add the latest one");
    expect(latest.last.result?.cart?.items.map((line) => line.dish_id)).toContain(items[19].id);
    const hinglish = await owner.send("naye wale mein se doosra add karo");
    expect(hinglish.last.result?.cart?.items.map((line) => line.dish_id)).toContain(items[11].id);
    const outside = await owner.send("the 12th of the new ones");
    expect(outside.last.assistant_text).toMatch(/only 20 options|sirf 20 options/);
    expect(modelCalls).not.toHaveBeenCalled();
  });

  it("opens a restaurant's menu from a text ordinal on a mixed list", async ({ skip }) => {
    if (!seeded) skip();
    vi.stubEnv("ENABLE_HINGLISH", "");
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: [] });
    const list = await owner.send("Show dosa options");
    const offers = list.last.result!.offers;
    for (const [phrase, index] of [["open the menu for option 2", 1], ["view the menu of the first one", 0]] as const) {
      const menu = await owner.send(phrase);
      expect(menu.last.result?.list, phrase).toMatchObject({ kind: "menu", restaurant_id: offers[index].restaurant.restaurant_id });
      await owner.send("go back to the previous list");
    }
  });

  it("parses Hinglish budgets, allergies, request-only exclusions and meals without changing saved restrictions", async ({ skip }) => {
    if (!seeded) skip();
    const strict = await http.web({ city: "Bengaluru", diet: "veg", allergens: ["gluten"] });
    expect((await strict.send("₹300 se kam mein dosa dikhao")).state.hard.max_total).toBe(299);
    const inclusive = await http.web({ city: "Bengaluru", diet: "veg", allergens: [] });
    expect((await inclusive.send("₹300 tak dosa dikhao")).state.hard.max_total).toBe(300);

    const peanut = await strict.send("Bina moongfali");
    expect(peanut.state.hard.avoid).toEqual(["peanut"]);
    const nuts = await strict.send("Nuts se allergy hai");
    expect(nuts.last.assistant_text).toMatch(/^Do you avoid peanuts, tree nuts, or both\? Matlab: /);
    expect(nuts.state.hard.avoid).toEqual(["peanut"]);
    expect(nuts.state.hard.max_total).toBe(299);

    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: [] });
    modelCalls.mockClear();
    const fresh = await owner.send("Aaj dosa nahi, kuch naya");
    const shown = fresh.last.result!.offers;
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.some((offer) => dishProfile(offer.best.name).families.includes("dosa"))).toBe(false);
    expect(fresh.state.list?.request.exclude).toEqual(["dosa"]);
    expect(modelCalls).not.toHaveBeenCalled();
  });

  it("sends a named Hinglish meal once as prefer.meal, without the clock meal", async ({ skip }) => {
    if (!seeded) skip();
    vi.stubEnv("ENABLE_TIME_HINTS", "1");
    vi.stubEnv("TWIGGY_TEST_CLOCK", "2026-12-23T17:00:00+05:30");
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: [] });
    const turn = await owner.send("Nashta dikhao");
    expect(searches.map((args) => (args.prefer as { meal?: string } | undefined)?.meal)).toEqual(["breakfast"]);
    expect(turn.state.soft.meal).toBe("breakfast");
    expect(turn.last.result?.reasons?.some((reason) => /snack|evening/i.test(reason.text)) ?? false).toBe(false);
    expect(modelCalls).not.toHaveBeenCalled();
  });

  it("recovers a transient primary failure once, and never runs part of a condition during an outage", async ({ skip }) => {
    if (!seeded) skip();
    vi.stubEnv("LLM_MODEL", "fixture-timeout");
    vi.stubEnv("LLM_FALLBACK_PROVIDER", "fixture");
    vi.stubEnv("LLM_FALLBACK_MODEL", "fixture-discovery");
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: [] });
    const recovered = await owner.send("kuch dosa jaisa batao");
    expect(recovered.last.status).toBe("complete");
    expect(recovered.last.result?.offers.length).toBeGreaterThan(0);
    await owner.send("add the 1st one");

    vi.stubEnv("LLM_FALLBACK_PROVIDER", "");
    const before = (await owner.cart("view")).data!;
    const outage = await owner.send("do kar do jab tak 500 ke andar ho");
    expect(outage.last.result?.error?.code).toBe("PROVIDER_UNAVAILABLE");
    expect(outage.last.assistant_text).toBe("Main yeh condition abhi check nahi kar paya, isliye kuch nahi badla. Cart ke + aur − buttons use kijiye, ya thodi der baad phir try kijiye.");
    expect(outage.state.hard.max_total).toBeUndefined();
    expect((await owner.cart("view")).data).toMatchObject({ version: before.version, items: [{ quantity: 1 }] });
  });

  it("keeps English replies and the P07.5 path when Hinglish is switched off", async ({ skip }) => {
    if (!seeded) skip();
    vi.stubEnv("ENABLE_HINGLISH", "");
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: [] });
    const turn = await owner.send("dosa dikhao");
    expect(turn.state.locale).toBe("en");
    expect(modelCalls).toHaveBeenCalledTimes(1);
    expect(turn.last.assistant_text).toMatch(/^Here /);
  });
});
