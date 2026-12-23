import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDatabase } from "../../../src/db/client";
import { conversations, profiles, turns } from "../../../src/db/schema";
import { testDatabaseUrl } from "../database";
import { scenarioServer } from "./http";

// P07.5 final review regressions over real HTTP: chat route, official MCP client
// and server, PostgreSQL. Assertions read the authoritative cart and saved state.
describe.skipIf(!testDatabaseUrl)("P07.5 final review regressions", { timeout: 90_000 }, () => {
  let http: Awaited<ReturnType<typeof scenarioServer>>;
  let seeded = false;
  let dropAddReply = false;
  beforeAll(async () => {
    http = await scenarioServer(undefined, (name) => dropAddReply && name === "add_to_cart");
    seeded = Boolean(await getDatabase().query.dishes.findFirst({ where: (d, { eq }) => eq(d.id, "D1547") }));
  });
  afterAll(async () => { await http?.close(); });

  const tools = (turn: { tool_summary: { name: string; phase: string }[] }) => turn.tool_summary.filter((event) => event.phase === "start").map((event) => event.name);

  it("adds two listed dishes in one atomic MCP write and recovers an interrupted one from its single receipt", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.owner("Bengaluru", "veg", ["peanut"]);
    const menu = await owner.send("View menu", { selection: { kind: "menu", ref: "R085" } });
    const [first, second, third] = menu.last.result!.offers.map((offer) => offer.best);
    const both = await owner.send("add the first and second");
    expect(tools(both.last)).toEqual(["add_to_cart"]);
    expect(both.last.result?.cart?.items.map((line) => line.dish_id).sort()).toEqual([first.dish_id, second.dish_id].sort());
    expect(both.state.cartVersion).toBe(1);
    expect(both.last.assistant_text).toMatch(/^I've added one .+ and one .+ from /);

    // The write commits but its reply is lost: the turn cannot know the outcome.
    dropAddReply = true;
    const { revision } = await owner.read();
    const body = { conversation_id: owner.id, client_id: randomUUID(), revision, text: "add the second and third" };
    expect(await (await http.post("/api/chat", body, owner.bearer)).text()).toContain("CHECK_CART");
    dropAddReply = false;
    const running = (await owner.read()).turns.at(-1)!;
    expect(running.status).toBe("running");
    // A retry of the same request while it runs is refused, not executed twice.
    expect((await http.post("/api/chat", body, owner.bearer)).status).toBe(409);
    await getDatabase().update(turns).set({ leaseUntil: sql`clock_timestamp() - interval '1 second'` }).where(eq(turns.id, running.id));
    const recovered = await owner.read();
    const turn = recovered.turns.at(-1)!;
    expect(turn.status).toBe("interrupted");
    const expected = new Map([[first.dish_id, 1], [second.dish_id, 2], [third.dish_id, 1]]);
    expect(new Map(turn.result!.cart!.items.map((line) => [line.dish_id, line.quantity]))).toEqual(expected);
    expect(recovered.state.cartVersion).toBe(2);
    // Replaying the same client request returns the recorded outcome and adds nothing.
    expect(await (await http.post("/api/chat", body, owner.bearer)).text()).toContain("event: done");
    const client = await owner.client();
    try {
      const cart = await client.call("view_cart", {});
      expect(cart.data?.version).toBe(2);
      expect(new Map(cart.data!.items.map((line) => [line.dish_id, line.quantity]))).toEqual(expected);
    } finally { await client.close(); }
  });

  it("asks once before a multi-dish add that breaks the chat budget, then adds both after approval", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: null });
    await owner.send("Show me masala dosa up to ₹600");
    const menu = await owner.send("View menu", { selection: { kind: "menu", ref: "R085" } });
    const offers = menu.last.result!.offers.map((offer) => offer.best);
    const pair = offers.map((dish, index) => ({ dish, index })).filter(({ dish }) => dish.price > 300).slice(0, 2);
    if (pair.length < 2) skip();
    const over = await owner.send(`add option ${pair[0].index + 1} and option ${pair[1].index + 1}`);
    const total = pair[0].dish.price + pair[1].dish.price;
    expect(over.last.result?.error?.code).toBe("BUDGET_EXCEEDED");
    expect(over.last.assistant_text).toContain(`₹${total}`);
    expect(over.state.pending).toMatchObject({ kind: "revise_limit", amount: total, then: { action: "add", extra: [{ dishId: pair[1].dish.dish_id }] } });
    expect((await owner.cart("view")).data).toMatchObject({ version: 0, items: [] });
    const approved = await owner.send("Raise", { selection: { kind: "action", ref: "approve" } });
    expect(approved.last.result?.cart?.items.map((line) => line.dish_id).sort()).toEqual([pair[0].dish.dish_id, pair[1].dish.dish_id].sort());
    expect(approved.state.hard.max_total).toBe(total);
  });

  describe("replacement within the active budget (Mumbai, Jain, no gluten or peanuts, R062)", () => {
    async function setup(budget: number | null, chatLimit: boolean) {
      const owner = await http.web({ city: "Mumbai", diet: "jain", allergens: ["gluten", "peanut"], budget });
      await owner.send(chatLimit ? "Show me millet khichdi up to ₹540" : "Show me millet khichdi");
      const added = await owner.cart("add", { expected_version: 0, dish_id: "D1547", quantity: 2 });
      expect(added.data).toMatchObject({ total: 540, items: [{ dish_id: "D1547", quantity: 2 }] });
      return owner;
    }

    it("explains the exact extra budget for each milder dish and swaps only after an explicit raise", async ({ skip }) => {
      if (!seeded) skip();
      const owner = await setup(null, true);
      const ask = await owner.send("Find something less spicy");
      // D1530, D1541 and D1550 are the only milder (spice 0) eligible dishes; two of each cost ₹810, ₹810 and ₹676.
      expect(ask.last.result?.offers).toEqual([]);
      expect(ask.last.assistant_text).toContain("three milder dishes than Millet Khichdi (Combo) (it's spice 1/5)");
      expect(ask.last.assistant_text).toContain("none fits your ₹540 budget at two servings");
      expect(ask.last.assistant_text).toContain("Quinoa Salad (Combo) would bring your cart to ₹676 (₹136 over)");
      expect(ask.last.assistant_text).toContain("₹810 (₹270 over)");
      expect(ask.last.assistant_text).toContain("Nothing changed — your cart still has two × Millet Khichdi (Combo) (₹540)");
      expect(ask.last.result?.actions?.map((action) => action.kind)).toEqual(["approve", "search_elsewhere", "cancel_replace"]);
      expect(ask.state.pending).toMatchObject({ kind: "revise_limit", amount: 676, then: { action: "swap", dishId: "D1547", replacement: "D1550", quantity: 2 } });
      expect((await owner.cart("view")).data).toMatchObject({ total: 540, limit_inr: 540, items: [{ dish_id: "D1547", quantity: 2 }] });

      const swapped = await owner.send("Raise to ₹676 and swap", { selection: { kind: "action", ref: "approve" } });
      expect(swapped.last.result?.cart).toMatchObject({ total: 676, limit_inr: 676, items: [{ dish_id: "D1550", quantity: 2 }] });
      expect(swapped.state.hard.max_total).toBe(676);
      expect(swapped.state.replace).toBeNull();
      expect(swapped.last.assistant_text).toBe("Your budget for this order is now ₹676, and I've swapped in two × Quinoa Salad (Combo). Your total is ₹676.");
    });

    it("keeps the cart and the budget when the raise is declined", async ({ skip }) => {
      if (!seeded) skip();
      const owner = await setup(null, true);
      await owner.send("Find something less spicy");
      const kept = await owner.send("Keep", { selection: { kind: "action", ref: "decline" } });
      expect(kept.state.hard.max_total).toBe(540);
      expect(kept.state.replace).toBeNull();
      expect((await owner.cart("view")).data).toMatchObject({ total: 540, items: [{ dish_id: "D1547", quantity: 2 }] });
    });

    it("points to the profile when the saved profile budget is the limit", async ({ skip }) => {
      if (!seeded) skip();
      const owner = await setup(600, false);
      const ask = await owner.send("Find something less spicy");
      expect(ask.last.assistant_text).toContain("none fits your ₹600 budget at two servings");
      expect(ask.last.assistant_text).toContain("₹676 (₹76 over)");
      expect(ask.last.assistant_text).toContain("saved profile budget");
      expect(ask.last.result?.actions?.map((action) => action.kind)).toEqual(["profile", "search_elsewhere", "cancel_replace"]);
      expect(ask.state.pending).toBeNull();
      expect((await owner.cart("view")).data).toMatchObject({ total: 540, items: [{ dish_id: "D1547", quantity: 2 }] });
    });
  });

  it("keeps an unresolved nut allergy through cancellation and topic changes, and gates conflicting writes", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Mumbai", diet: "jain", allergens: ["gluten"], budget: null });
    const asked = await owner.send("I am allergic to nuts");
    expect(asked.last.assistant_text).toBe("Do you avoid peanuts, tree nuts, or both?");
    expect(asked.state.caution).toMatchObject({ avoid: ["peanut", "tree_nut"] });

    const cancelled = await owner.send("Cancel");
    expect(cancelled.state.pending).toBeNull();
    expect(cancelled.state.caution).toMatchObject({ avoid: ["peanut", "tree_nut"] });
    expect(cancelled.state.hard.avoid ?? []).toEqual([]);
    expect(cancelled.last.assistant_text).toMatch(/set that question aside.*peanuts or tree nuts/);

    // A later search leaves nut dishes out without storing a restriction, and says so.
    const salads = await owner.send("Show me quinoa salad");
    expect(salads.last.result!.offers.every((offer) => !offer.best.allergens.some((a) => a === "peanut" || a === "tree_nut"))).toBe(true);
    expect(salads.last.assistant_text).toContain("You mentioned a nut allergy");
    expect(salads.state.hard.avoid ?? []).toEqual([]);

    // A write of a dish that declares tree nuts needs the answer first; nothing changes.
    const blocked = await owner.cart("add", { expected_version: 0, dish_id: "D1532", quantity: 1 });
    expect(blocked.error?.code).toBe("CLARIFICATION_REQUIRED");
    expect((await owner.cart("view")).data?.items).toEqual([]);
    const safe = await owner.cart("add", { expected_version: 0, dish_id: "D1547", quantity: 1 });
    expect(safe.data?.items).toEqual([expect.objectContaining({ dish_id: "D1547" })]);

    // Answering in a later turn resolves it as a conversation restriction only.
    const both = await owner.send("both");
    expect(both.state.caution).toBeNull();
    expect(both.state.hard.avoid).toEqual(expect.arrayContaining(["peanut", "tree_nut"]));
    const [room] = await getDatabase().select({ ownerId: conversations.ownerId }).from(conversations).where(eq(conversations.id, owner.id));
    const [profile] = await getDatabase().select({ allergens: profiles.allergens }).from(profiles).where(eq(profiles.id, room.ownerId));
    expect(profile.allergens).toEqual(["gluten"]);
  });

  it("continues a changed topic during the allergy question, blocks review of a conflicting cart, and accepts 'neither'", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Mumbai", diet: "jain", allergens: ["gluten"], budget: null });
    expect((await owner.cart("add", { expected_version: 0, dish_id: "D1532", quantity: 1 })).data?.items).toHaveLength(1);
    await owner.send("I'm allergic to nuts");
    const topic = await owner.send("Show me sprouts chaat");
    expect(topic.state.pending).toBeNull();
    expect(topic.state.caution).not.toBeNull();
    expect(topic.last.result!.offers.length).toBeGreaterThan(0);
    expect(topic.last.assistant_text).toContain("You mentioned a nut allergy");
    const review = await owner.send("checkout");
    expect(review.last.result?.error?.code).toBe("CLARIFICATION_REQUIRED");
    expect(review.last.assistant_text).toContain("Quinoa Salad (Regular) in your cart may conflict with the allergy you mentioned");
    expect(review.last.result?.review_id).toBeUndefined();
    const neither = await owner.send("neither");
    expect(neither.state.caution).toBeNull();
    expect(neither.state.hard.avoid ?? []).toEqual([]);
  });

  it("anchors relative requests on the named dish, the replacement target or the most recent topic", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: null });
    const menu = await owner.send("View menu", { selection: { kind: "menu", ref: "R085" } });
    const added = await owner.send("add the first one");
    const inCart = added.last.result!.cart!.items[0];
    expect(added.state.topic).toBe("cart");
    expect(menu.last.result!.offers[0].best.dish_id).toBe(inCart.dish_id);

    // A newer list is the latest topic: "less spicy" refines it rather than replacing the cart dish.
    const idli = await owner.send("Show me idli");
    expect(idli.state.topic).toBe("list");
    const listed = idli.last.result!.offers.map((offer) => offer.best);
    const milder = await owner.send("show me something less spicy");
    expect(milder.last.result?.list?.kind).toBe("recommendations");
    expect(milder.state.replace).toBeNull();
    expect(milder.last.assistant_text).toMatch(/milder options than spice \d\/5 \(the top suggestions\)|already spice 0\/5, the mildest/);

    // An explicitly named cart dish wins over the list.
    const cheaper = await owner.send(`something cheaper than the ${inCart.name}`);
    expect(cheaper.last.result?.list?.kind ?? "none").not.toBe("recommendations");
    expect(cheaper.state.replace?.dishId ?? cheaper.state.pending).toBeTruthy();

    // An explicit position anchors on that option, not the first one.
    await owner.send("Show me idli");
    const second = listed[1];
    const anchored = await owner.send("something less spicy than the second one");
    expect(anchored.last.assistant_text).toContain(second.name);
    expect(anchored.last.result!.offers.map((offer) => offer.best.dish_id)).not.toContain(second.dish_id);

    // "Similar" with several options and nothing named is genuinely ambiguous.
    await owner.send("Show me idli");
    const similar = await owner.send("show me something similar");
    expect(similar.last.assistant_text).toMatch(/^Similar to which one\?/);
  });

  it("searches dishes across restaurants by default and restaurants when asked", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: null });
    const dishes = await owner.send("Show me dosa");
    expect(tools(dishes.last)).toEqual(["search_restaurants", "view_cart"]);
    const offers = dishes.last.result!.offers;
    expect(offers.length).toBe(10);
    expect(offers.every((offer) => /dosa/i.test(offer.best.name))).toBe(true);
    expect(dishes.last.result?.list).toMatchObject({ matching: 15, next_offset: 10 });
    const more = await owner.send("show more");
    expect(more.last.result?.list).toMatchObject({ start: 11, next_offset: null });
    expect(more.last.result!.offers).toHaveLength(5);
    const places = await owner.send("Show me restaurants serving dosa");
    const ids = places.last.result!.offers.map((offer) => offer.restaurant.restaurant_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(2);
    expect(places.last.assistant_text).toMatch(/^Here are two restaurants serving dosa/);
  });
});
