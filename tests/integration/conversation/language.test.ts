import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as workflow from "../../../src/ai/discovery-workflow";
import { dishProfile } from "../../../src/commerce/dish-map";
import { getDatabase } from "../../../src/db/client";
import { cartItems, carts, dishes, orders, restaurants } from "../../../src/db/schema";
import { readChatStream } from "../../../src/lib/chat-stream";
import { testDatabaseUrl } from "../database";
import { deliver, identity, resetSignupWindow } from "../recommend/support";
import { decideReview } from "../../../src/commerce/checkout";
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
      spiceLevel: index % 5, allergens: index === 24 ? ["peanut" as const] : [], pricePaise: (110 + index * 3) * 100, prepMinutes: 10, rating: 4.95 - index * 0.01,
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
    await db.delete(orders).where(eq(orders.restaurantId, shopId));
    await db.delete(dishes).where(inArray(dishes.id, fixtureIds));
    await db.delete(restaurants).where(eq(restaurants.id, shopId));
    await resetSignupWindow();
    await http?.close();
  });

  it("delivers an evaluation preview only to the initiating SSE stream", async () => {
    const owner = await http.owner("Chennai");
    await owner.send("Show lingo curry");
    const added = await owner.send("Pick the first option");
    expect(added.last.result?.cart?.restaurant_id).toBe(shopId);
    const body = { conversation_id: owner.id, client_id: crypto.randomUUID(), revision: added.revision, text: "checkout" };
    const response = await http.post("/api/chat", body, owner.bearer);
    const confirmations: string[] = [];
    await readChatStream(response, event => {
      if (event.name === "eval_review") {
        expect(event.data.mode).toBe("eval");
        expect(event.data.cart.items).toEqual(added.last.result?.cart?.items);
        confirmations.push(event.data.confirmation_id);
      }
    });
    expect(confirmations.length).toBe(1);
    expect(JSON.stringify(await owner.read()).includes(confirmations[0])).toBe(false);
    const replay = await (await http.post("/api/chat", body, owner.bearer)).text();
    expect(replay.includes("eval_review")).toBe(false);
    expect(replay.includes(confirmations[0])).toBe(false);
    const client = await owner.client();
    try {
      const result = await client.call("place_order", { confirmation_id: confirmations[0] });
      expect(result.data && "order" in result.data).toBe(true);
    } finally { await client.close(); }
    const web = await http.web({ city: "Chennai", diet: "veg", allergens: [] });
    await web.send("Show lingo curry");
    await web.send("Pick the first option");
    const reviewed = await web.send("checkout");
    expect(reviewed.state.reviewId).toBeTruthy();
    expect(/eval_review|confirmation_id/.test(reviewed.stream)).toBe(false);
  });

  it("rechecks a delivered favourite against current restrictions without a private catalogue", async () => {
    vi.stubEnv("ENABLE_MEMORY", "1");
    for (const restricted of [false, true]) {
      const owner = await http.web({ city: "Chennai", diet: "veg", allergens: restricted ? ["peanut"] : [] });
      const { ownerId } = await identity(owner.email);
      await deliver(ownerId, [fixtureIds[24]], 600);
      const welcome = await owner.send("Suggestions for you", { selection: { kind: "welcome", ref: "start" } });
      expect(welcome.last.status).toBe("complete");
      expect(welcome.state.choices.length).toBeGreaterThan(0);
      if (restricted) expect(welcome.state.choices).not.toContain(fixtureIds[24]);
      else expect(welcome.state.choices[0]).toBe(fixtureIds[24]);
      expect(starts(welcome.last).filter(name => writes.has(name))).toEqual([]);
      expect(modelCalls).not.toHaveBeenCalled();
    }
  });

  it("rejects over-budget multi-adds atomically and replays a valid edit once", async () => {
    const owner = await http.owner("Chennai");
    const client = await owner.client();
    try {
      const edit = { expected_version: 0, dish_id: fixtureIds[0], quantity: 1,
        additional_items: [{ dish_id: fixtureIds[1], quantity: 1 }] };
      const blocked = await client.call("add_to_cart", { ...edit, filters: { max_total: 200 } });
      expect(blocked.error?.code).toBe("BUDGET_EXCEEDED");
      expect((await client.call("view_cart", {})).data).toMatchObject({ version: 0, items: [] });
      const valid = { ...edit, request_id: crypto.randomUUID() };
      const first = await client.call("add_to_cart", valid);
      expect(first.data).toMatchObject({ version: 1, total: 223 });
      expect((await client.call("add_to_cart", valid)).data).toEqual(first.data);
      expect((await client.call("view_cart", {})).data?.items).toHaveLength(2);
    } finally { await client.close(); }
  });

  it.for([
    { city: "Chennai", diet: "veg", dish_id: fixtureIds[24] },
    { city: "Mumbai", diet: "jain", dish_id: "D1532" },
  ])("invalidates an earlier challenge for an unresolved allergy in $city", async ({ city, diet, dish_id }, { skip }) => {
    if (city === "Mumbai" && !seeded) skip();
    const owner = await http.web({ city, diet, allergens: ["gluten"] });
    expect((await owner.cart("add", { expected_version: 0, dish_id, quantity: 1 })).data?.items).toHaveLength(1);
    const id = (await owner.send("checkout")).state.reviewId!;
    const actor = { ...await identity(owner.email), db: getDatabase() };
    const challenge = await decideReview(actor, id, 1);
    await owner.send("I'm allergic to nuts");
    expect((await owner.send("Cancel")).state.caution).toBeTruthy();
    await expect(decideReview(actor, id, 1, { nonce: challenge.stage_nonce!, value: "approve" }))
      .rejects.toMatchObject({ code: "PREVIEW_STALE" });
  });

  it("preserves hard restrictions through budget changes and rejects negated changes", async () => {
    const owner = await http.web({ city: "Chennai", diet: "nonveg", allergens: [] });
    const limited = await owner.send("Set my budget to 600, no eggs");
    expect(limited.state.hard).toMatchObject({ max_total: 600, avoid: ["egg"] });
    expect((await owner.send("Don't raise my budget to 800")).state.hard.max_total).toBe(600);
    expect((await owner.send("Keep it within 30 minutes")).state.hard).toMatchObject({ max_total: 600, max_eta: 30 });
  });

  it("only removes a populated cart's budget when this thread owns it", async () => {
    for (const external of [true, false]) {
      const owner = await http.web({ city: "Chennai", diet: "veg", allergens: [] });
      await owner.send("Set my budget to 600");
      const item = await owner.cart("add", { expected_version: 0, dish_id: fixtureIds[0], quantity: 1 });
      expect(item.data?.limit_inr).toBe(600);
      const { ownerId } = await identity(owner.email);
      if (external) await getDatabase().update(carts).set({ capThreadId: null }).where(eq(carts.ownerId, ownerId));
      await owner.send("Remove the budget for this order");
      const [saved] = await getDatabase().select().from(carts).where(eq(carts.ownerId, ownerId));
      expect(saved.hard).toEqual(external ? { max_total: 600 } : {});
      expect(saved.version).toBe(external ? 1 : 2);
    }
  });

  it("revalidates milder card swaps and merged quantities against the locked menu", async () => {
    const owner = await http.web({ city: "Chennai", diet: "veg", allergens: [] });
    const add = (index: number, quantity: number, expected_version: number) =>
      owner.cart("add", { dish_id: fixtureIds[index], quantity, expected_version });
    expect((await add(0, 49, 0)).ok).toBe(true);
    expect((await add(3, 2, 1)).ok).toBe(true);
    const choices = await owner.send("Find something less spicy");
    expect(choices.state.list?.request.lessSpicy).toBe(true);
    expect(choices.state.choices).not.toContain(fixtureIds[0]);
    const swap = (index: number) => owner.cart("swap", { dish_id: fixtureIds[3], replacement_id: fixtureIds[index], expected_version: 2 });
    expect((await swap(4)).error?.code).toBe("FILTER_CONFLICT");
    expect((await swap(2)).ok).toBe(true);
    const { ownerId } = await identity(owner.email);
    const [line] = await getDatabase().select().from(cartItems).where(eq(cartItems.ownerId, ownerId))
      .then(items => items.filter(item => item.dishId === fixtureIds[2]));
    expect(line.predicates).toMatchObject({ max_spice: 2 });
  });

  it("rejects a cancelled or unmatched choice even when the label is an add command", async () => {
    const owner = await http.web({ city: "Chennai", diet: "veg", allergens: [] });
    const asked = await owner.send("Order two lingo curry");
    const pick = asked.last.result!.offers[0].best;
    const choose = (ref: string) => owner.send("Add " + pick.dish_id, { selection: { kind: "choice", ref } });
    const mismatch = await choose("D9999");
    expect(starts(mismatch.last).filter(name => writes.has(name))).toEqual([]);
    expect(mismatch.state.pending).toMatchObject({ kind: "clarify", quantity: 2 });
    await owner.send("Cancel");
    const stale = await choose(pick.dish_id);
    expect(starts(stale.last).filter(name => writes.has(name))).toEqual([]);
    expect((await owner.cart("view")).data?.items).toHaveLength(0);
    const fresh = await owner.send("Order two lingo curry");
    const second = fresh.state.choices[1];
    const valid = await choose(second);
    expect(valid.last.result?.cart?.items).toMatchObject([{ dish_id: second, quantity: 2 }]);
    expect(valid.state.reviewId).toBeTruthy();
    expect(valid.last.result?.order).toBeUndefined();
  });

  it("requires a choice for named alternatives unless the user delegates", async () => {
    const owner = await http.web({ city: "Chennai", diet: "veg", allergens: [] });
    const asked = await owner.send("Order two lingo curry");
    expect(asked.state.pending).toMatchObject({ kind: "clarify", quantity: 2 });
    expect((await owner.cart("view")).data?.items).toHaveLength(0);
    const delegated = await owner.send("Order two lingo curry, you choose");
    expect(delegated.last.result?.cart?.items).toMatchObject([{ quantity: 2 }]);
    expect(delegated.state.reviewId).toBeTruthy();
    expect(delegated.last.result?.order).toBeUndefined();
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
    await owner.send("add the 3rd and 5th");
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
    // "doosra wala" answers that question (the second line it named), never adds visible option 2.
    const named = (await owner.cart("view")).data!.items;
    const reply = await owner.send("doosra wala");
    const after = (await owner.cart("view")).data!.items;
    expect(after).toHaveLength(2);
    expect(after.find((line) => line.dish_id === named[1].dish_id)?.quantity).toBe(2);
    expect(after.find((line) => line.dish_id === named[0].dish_id)?.quantity).toBe(named[0].quantity);
    expect(reply.last.assistant_text).toContain("Ho gaya");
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
    // "The latest one" now has two readings (option 20, last shown; option 11, first new and just added):
    // one question, nothing changes, and the reply answers that question.
    const latest = await owner.send("add the latest one");
    expect(latest.last.assistant_text).toBe(`By "the latest one", do you mean option 20 (${items[19].name}, the last one shown) or option 11 (${items[10].name}, the first of the new ones)? Nothing has changed yet.`);
    expect(starts(latest.last).some((name) => writes.has(name))).toBe(false);
    const answered = await owner.send("the first one");
    expect(answered.last.result?.cart?.items.map((line) => line.dish_id)).toContain(items[19].id);
    expect(answered.last.result?.cart?.items).toHaveLength(3);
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

  // Natural wording is read by the model; here the model's reading is injected (including wrong
  // readings) so the independent checks and the live-cart decision are what is tested.
  it("runs a model-read condition only after checking it against the customer's own words", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: [] });
    const first = (await owner.send("Show dosa options")).last.result!.offers[0].best;
    await owner.send("add the 1st one");
    const reading = (proposal: Partial<workflow.Proposal>) => modelCalls.mockImplementationOnce(async () => ({ hard: {}, soft: {}, unresolved: [], ...proposal } as workflow.Proposal));
    const quantity = async () => (await owner.cart("view")).data!.items[0].quantity;
    const two = first.price * 2;

    reading({ action: "set", quantity: 2, hard: { max_total: two - 1 } });
    const blocked = await owner.send(`could you make it two, as long as I don't end up paying more than ${two - 1} in total`);
    expect(blocked.last.assistant_text).toMatch(new RegExp(`^Two × .+ would cost ₹${two.toLocaleString("en-IN")}, over the ₹${(two - 1).toLocaleString("en-IN")} limit`));
    expect(blocked.state.hard.max_total).toBeUndefined();
    expect(await quantity()).toBe(1);

    // The model forgot that "below" is strict; the checked limit is one rupee lower, and two still fits exactly.
    reading({ action: "set", quantity: 2, hard: { max_total: two + 1 } });
    const allowed = await owner.send(`bump it to two provided the bill stays below ${two + 1}`);
    expect(allowed.last.assistant_text).toContain(`within your ₹${two.toLocaleString("en-IN")} condition`);
    expect(await quantity()).toBe(2);
    expect(allowed.state.hard.max_total).toBeUndefined();

    // Wrong readings change nothing: an absolute quantity for "one more", a quantity never said,
    // a limit never written, a non-price condition, and an inverted condition.
    for (const [text, proposal] of [
      ["bump it up a bit as long as everything stays under 5000", { action: "set", quantity: 4, hard: { max_total: 4999 } }],
      ["make it four as long as everything stays under 9999", { action: "set", quantity: 4, hard: { max_total: 12_000 } }],
      ["make it four if it arrives within 30 minutes", { action: "set", quantity: 4, hard: { max_eta: 30 } }],
      ["make it four unless the total goes over 9999", { action: "set", quantity: 4, hard: { max_total: 9999 } }],
    ] as const) {
      reading(proposal as Partial<workflow.Proposal>);
      const before = modelCalls.mock.calls.length;
      const refused = await owner.send(text);
      expect(modelCalls.mock.calls.length, text + " → " + refused.last.assistant_text).toBe(before + 1);
      expect(refused.last.assistant_text, text).toMatch(/haven't changed your cart|haven't touched your cart/);
      expect(starts(refused.last).some((name) => writes.has(name)), text).toBe(false);
      expect(await quantity(), text).toBe(2);
      expect(refused.state.hard.max_total, text).toBeUndefined();
    }

    // The customer's own "one more" outranks a wrong absolute reading (set 5): 2 + 1, then checked.
    reading({ action: "set", quantity: 5, hard: { max_total: 4999 } });
    const more = await owner.send("one more please, as long as everything stays under 5000");
    expect(more.last.result?.cart?.items[0].quantity).toBe(3);
    // "Bump it to four" read by the model as "add 4" sets four, the number the customer said.
    reading({ action: "add", quantity: 4, hard: { max_total: 4999 } });
    const bumped = await owner.send("fine, bump it to four provided everything stays below 5000");
    expect(bumped.last.result?.cart?.items[0].quantity).toBe(4);

    // A Hinglish wording the fast path does not know goes to the model, with the same checks.
    const five = first.price * 5;
    reading({ action: "add", quantity: 5, hard: { max_total: five } });
    const hinglish = await owner.send(`agar total ${five} se upar na jaye to paanch kar do`);
    expect(hinglish.state.locale).toBe("hi-Latn");
    expect(hinglish.last.result?.cart?.items[0].quantity).toBe(5);
    expect(hinglish.last.assistant_text).toContain("ki condition ke andar");
    // Every injected reading was used by the turn it was meant for (Show dosa + 9 conditional turns).
    expect(modelCalls).toHaveBeenCalledTimes(10);
  });

  it("answers general replies in Hinglish from the same facts while checkout text stays English", async () => {
    const owner = await http.web({ city: "Chennai", diet: "veg", allergens: [] });
    const list = await owner.send("lingo curry dikhao");
    expect(list.state.locale).toBe("hi-Latn");
    const menu = await owner.send("pehle wale ka menu dikhao");
    expect(menu.last.result?.list).toMatchObject({ kind: "menu", restaurant_id: shopId });
    expect(menu.last.assistant_text).toBe(`${shop} ki saari 25 dishes vegetarian mein fit hoti hain. Yeh rahi pehli 10.`);
    expect((await owner.send("option 40 add karo")).last.assistant_text).toMatch(/^Current list mein sirf 10 options hain/);
    const added = await owner.send("teesra wala add karo");
    expect(added.last.assistant_text).toMatch(/cart mein add kar diya\. Ab total ₹[\d,]+ hai\.$/);
    // The order review summary is English in every thread language.
    const review = await owner.send("checkout");
    expect(review.last.assistant_text).toMatch(/^Here is your order review for ₹[\d,]+\. Nothing is placed until you approve it\./);
    expect(modelCalls).not.toHaveBeenCalled();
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
