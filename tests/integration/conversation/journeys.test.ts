import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDatabase } from "../../../src/db/client";
import { testDatabaseUrl } from "../database";
import { scenarioServer } from "./http";

// Multi-turn customer journeys over real HTTP: browser session, chat route,
// official MCP client and server, PostgreSQL. Each assertion checks the
// authoritative cart or saved state, not only the reply text.
describe.skipIf(!testDatabaseUrl)("P07.5 grounded conversation journeys", { timeout: 60_000 }, () => {
  let http: Awaited<ReturnType<typeof scenarioServer>>;
  let seeded = false;
  beforeAll(async () => {
    http = await scenarioServer();
    seeded = Boolean(await getDatabase().query.dishes.findFirst({ where: (d, { eq }) => eq(d.id, "D1537") }));
  });
  afterAll(async () => { await http?.close(); });

  it("reproduces the reported Mumbai Jain conversation with grounded ranking, references, budget recovery and swaps", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Mumbai", diet: "jain", allergens: ["gluten"], budget: null });

    const search = await owner.send("Show me something spicy and vegetarian under ₹300, no peanuts.");
    const offers = search.last.result!.offers;
    // The two eligible spice-3 dishes outrank higher-rated milder ones.
    expect(offers.slice(0, 2).map((offer) => offer.best.dish_id).sort()).toEqual(["D0341", "D1537"]);
    expect(offers.every((offer) => offer.best.jain_friendly && !offer.best.allergens.includes("gluten") && offer.best.price <= 299)).toBe(true);
    expect(offers.length).toBeGreaterThan(3);
    expect(search.last.assistant_text).toMatch(/closest/i);
    expect(search.last.assistant_text).toMatch(/spice 3/);
    expect(search.state.hard).toMatchObject({ diet: "veg", avoid: ["peanut"], max_total: 299 });
    expect(search.state.hard.min_spice).toBeUndefined();

    const dragon = offers.find((offer) => offer.restaurant.name === "Dragon Point 62")!;
    const menu = await owner.send("View menu at Dragon Point 62", { selection: { kind: "menu", ref: dragon.best.dish_id } });
    expect(menu.last.result?.list).toMatchObject({ kind: "menu", total: 25, matching: 5, start: 1 });
    expect(menu.last.result?.offers).toHaveLength(5);
    expect(menu.last.tool_summary.filter((event) => event.phase === "start").map((event) => event.name)).toEqual(["get_menu"]);
    const first = menu.last.result!.offers[0].best;
    expect(first.dish_id).toBe("D1537");

    const add = await owner.send("add the 1st one");
    expect(add.last.result?.cart?.items).toEqual([expect.objectContaining({ dish_id: first.dish_id, quantity: 1 })]);
    expect(add.last.assistant_text).toBe("I've added one Sprouts Chaat (Regular) from Dragon Point 62. Your total is ₹270.");

    const two = await owner.send("make it two");
    expect(two.last.result?.error?.code).toBe("BUDGET_EXCEEDED");
    expect(two.last.assistant_text).toContain("₹540");
    expect(two.last.assistant_text).toContain("₹241 over");
    expect(two.last.result?.actions?.map((action) => action.kind)).toEqual(["approve", "cheaper", "decline"]);
    expect(two.state.pending).toMatchObject({ kind: "revise_limit", amount: 540, then: { action: "set", quantity: 2 } });
    expect((await owner.cart("view")).data).toMatchObject({ total: 270, items: [{ quantity: 1 }] });

    const raised = await owner.send("Raise budget to ₹540 and continue", { selection: { kind: "action", ref: "approve" } });
    expect(raised.last.result?.cart).toMatchObject({ total: 540, limit_inr: 540, items: [{ dish_id: first.dish_id, quantity: 2 }] });
    expect(raised.state.hard.max_total).toBe(540);
    expect(raised.state.budgetOrigin).toBe("revision");

    const milder = await owner.send("Actually, find something less spicy");
    expect(milder.last.result?.list).toMatchObject({ kind: "replacements", replacing: { dish_id: first.dish_id, quantity: 2 } });
    const replacements = milder.last.result!.offers;
    expect(replacements.length).toBeGreaterThan(1);
    expect(replacements.every((offer) => offer.best.spice_level < first.spice_level && offer.best.price * 2 <= 540)).toBe(true);
    expect(milder.state.replace).toMatchObject({ dishId: first.dish_id, quantity: 2 });

    const swapped = await owner.send("Replace it with the second option");
    const chosen = replacements[1].best;
    expect(swapped.last.result?.cart?.items).toEqual([expect.objectContaining({ dish_id: chosen.dish_id, quantity: 2 })]);
    expect(swapped.state.replace).toBeNull();
    expect(swapped.last.assistant_text).toContain("kept the quantity at two");
  });

  it("revises, tightens and removes the chat budget from natural phrases without touching restrictions", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Mumbai", diet: "jain", allergens: ["gluten"], budget: null });
    await owner.send("Show me something spicy and vegetarian under ₹300, no peanuts.");
    const raised = await owner.send("Increase my budget to 600");
    expect(raised.state.hard).toMatchObject({ max_total: 600, diet: "veg", avoid: ["peanut"] });
    const denied = await owner.send("Don't set a price limit under 175 per dish");
    expect(denied.state.hard.max_price).toBeUndefined();
    expect(denied.state.hard).toMatchObject({ max_total: 600, avoid: ["peanut"] });
    const perItem = await owner.send("Keep it below 250 per item");
    expect(perItem.state.hard).toMatchObject({ max_total: 600, max_price: 249 });
    expect(perItem.last.assistant_text).toContain("I'll only suggest dishes up to");
    const removed = await owner.send("Forget the earlier price limit");
    expect(removed.state.hard.max_total).toBeUndefined();
    expect(removed.state.hard.max_price).toBeUndefined();
    expect(removed.state.hard).toMatchObject({ diet: "veg", avoid: ["peanut"] });
    const again = await owner.send("I can spend 500 instead");
    expect(again.state.hard.max_total).toBe(500);
  });

  it("keeps the saved profile budget authoritative and offers the profile instead of a chat override", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Mumbai", diet: "jain", allergens: ["gluten"], budget: 300 });
    const menu = await owner.send("Show Sprouts Chaat");
    expect(menu.last.result?.offers.length).toBeGreaterThan(0);
    await owner.send("add the first one");
    const two = await owner.send("make it two");
    expect(two.last.result?.error?.code).toBe("BUDGET_EXCEEDED");
    expect(two.last.assistant_text).toContain("saved profile budget");
    expect(two.last.result?.actions?.map((action) => action.kind)).toContain("profile");
    expect(two.state.pending).toBeNull();
    const raise = await owner.send("Increase my budget to 800");
    expect(raise.last.assistant_text).toContain("saved profile budget is ₹300");
    expect((await owner.cart("view")).data?.items[0].quantity).toBe(1);
  });

  it("continues numbered lists, goes back, compares and keeps replacement mode cancellable", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: [], budget: null });
    const dosa = await owner.send("Show me dosa");
    // Only two restaurants serve dosa in Bengaluru; their other dosas widen the choice.
    expect(new Set(dosa.last.result?.offers.map((offer) => offer.restaurant.restaurant_id)).size).toBe(2);
    expect(dosa.last.result!.offers.length).toBeGreaterThan(4);
    expect(dosa.last.result!.offers.every((offer) => /dosa/i.test(offer.best.name))).toBe(true);
    const search = await owner.send("Show me something vegetarian");
    expect(search.last.result?.offers).toHaveLength(10);
    const more = await owner.send("Show more options", { selection: { kind: "more", ref: "list" } });
    expect(more.last.result?.list?.start).toBe(11);
    expect(more.state.list?.items.length).toBeGreaterThan(10);
    const eleventh = more.state.list!.items[10];
    const compare = await owner.send("compare the second and eleventh");
    expect(compare.last.assistant_text).toContain("Option 11: " + eleventh.name);
    expect(compare.last.tool_summary).toEqual([]);

    const added = await owner.send("add the eleventh one");
    expect(added.last.result?.cart?.items[0].dish_id).toBe(eleventh.id);
    const menu = await owner.send("View menu", { selection: { kind: "menu", ref: eleventh.id } });
    expect(menu.last.result?.list?.kind).toBe("menu");
    const back = await owner.send("Go back to the previous options");
    expect(back.last.result?.list?.kind).toBe("recommendations");
    expect(back.last.result?.offers[0].best.dish_id).toBe(search.last.result!.offers[0].best.dish_id);

    const replace = await owner.send("Find a replacement for this dish", { selection: { kind: "replace", ref: eleventh.id } });
    expect(replace.state.replace?.dishId).toBe(eleventh.id);
    expect(replace.last.result?.actions?.[0].kind).toBe("cancel_replace");
    const cancel = await owner.send("cancel");
    expect(cancel.state.replace).toBeNull();
    expect(cancel.last.assistant_text).toMatch(/keep .* in your cart/i);
    expect((await owner.cart("view")).data?.items.map((item) => item.dish_id)).toEqual([eleventh.id]);

    const out = await owner.send("add the 40th one");
    expect(out.last.assistant_text).toMatch(/only \d+ options/);
    expect((await owner.cart("view")).data?.items).toHaveLength(1);
  });

  it("removes one unit, explains an empty list reference and never applies an ordinal without a list", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: null });
    const mild = await owner.send("show me something less spicy");
    expect(mild.state.soft.spice).toBe("mild");
    expect(mild.last.result?.offers.length).toBeGreaterThan(3);
    expect(mild.last.result!.offers.slice(0, 3).every((offer) => offer.best.spice_level <= 2)).toBe(true);
    const none = await owner.send("compare the second and third");
    expect(none.last.assistant_text).toContain("Option 2:");
    // The model clarifies but names "dosa comforting dish": search the food words.
    const craving = await owner.send("I'm craving a comforting dosa dish");
    expect(craving.last.assistant_text).toMatch(/^Here are some dosa options/);
    expect(craving.last.result?.offers.every((offer) => /dosa/i.test(offer.best.name))).toBe(true);
    // The model clarifies with no query: the message's own food word is confirmed by search.
    const guessed = await owner.send("I'm craving something comforting with idli");
    expect(guessed.last.assistant_text).toMatch(/^Here are some idli options/);
    // P09-R4 (case 8 variance): servings survive the model's clarification path too.
    const forTwo = await http.web({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: null });
    const shared = await forTwo.send("I'm craving a comforting dosa dish for two");
    expect(shared.last.assistant_text).toMatch(/^Here are some dosa options.*Which one should I add for two, or what should I change\?$/);
    expect(shared.state.pending).toMatchObject({ kind: "clarify", action: "add", quantity: 2 });
    const second = shared.last.result!.offers[1].best;
    const chosen = await forTwo.send("Option 2", { selection: { kind: "choice", ref: second.dish_id } });
    expect(chosen.last.result?.cart?.items).toEqual([expect.objectContaining({ dish_id: second.dish_id, quantity: 2 })]);
    const vague = await owner.send("I'm craving something nice");
    expect(vague.last.assistant_text).toMatch(/^What would you like to eat\?/);
    const fresh = await http.web({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: null });
    const empty = await fresh.send("add the second one");
    expect(empty.last.assistant_text).toMatch(/list of options/);
    expect(empty.state.cartVersion).toBe(0);
    const dosa = await owner.send("Show me dosa");
    const top = dosa.last.result!.offers[0].best.spice_level;
    const milder = await owner.send("show me something less spicy");
    if (top > 0) {
      expect(milder.last.assistant_text).toMatch(/^Here are milder options/);
      expect(milder.last.result!.offers[0].best.spice_level).toBeLessThan(top);
    }
    await owner.send("Show me dosa");
    await owner.send("add the first one");
    const three = await owner.send("make that three");
    expect(three.last.result?.cart?.items[0].quantity).toBe(3);
    const less = await owner.send("remove one");
    expect(less.last.result?.cart?.items[0].quantity).toBe(2);
    const more = await owner.send("add two more");
    expect(more.last.result?.cart?.items[0].quantity).toBe(4);
  });

  it("changes the food topic without carrying over servings or losing an allergy", async ({ skip }) => {
    if (!seeded) skip();
    const diner = await http.web({ city: "Bengaluru", diet: "veg", allergens: [], budget: null });
    const first = await diner.send("Show me dosa for three people, without peanuts");
    expect(first.state.pending).toMatchObject({ kind: "clarify", quantity: 3 });
    const next = await diner.send("Show me dessert");
    expect(next.state.pending).toBeFalsy();
    expect(next.last.result?.cart?.items ?? []).toHaveLength(0);
    expect(next.state.hard.avoid).toContain("peanut");
    const offers = next.last.result!.offers;
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every(o => o.restaurant.cuisine === "Desserts" && !o.best.allergens.includes("peanut"))).toBe(true);
    const add = await diner.send("Add option 1");
    expect(add.last.result?.cart?.items).toEqual([expect.objectContaining({ dish_id: offers[0].best.dish_id, quantity: 1 })]);
  });

  it("keeps an absent dish distinct from a cuisine or a restaurant name", async ({ skip }) => {
    if (!seeded) skip();
    const diner = await http.web({ city: "Pune", diet: "nonveg", allergens: [], budget: null });
    const result = await diner.send("Show me chicken biryani");
    expect(result.last.assistant_text).toMatch(/couldn't find chicken biryani/i);
    expect(result.last.assistant_text).not.toContain("that fits .");
    expect(result.last.result?.cart?.items ?? []).toHaveLength(0);
  });

  // P09-R8: a named cuisine is not a dish name. Its restaurants' dishes are the matches.
  it("finds a named cuisine such as seafood or street food, still applying every restriction", async ({ skip }) => {
    if (!seeded) skip();
    const coastal = await http.web({ city: "Chennai", diet: "nonveg", allergens: ["shellfish"], budget: null });
    const seafood = await coastal.send("show me seafood");
    const offers = seafood.last.result!.offers;
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((offer) => offer.restaurant.cuisine === "Seafood" && !offer.best.allergens.includes("shellfish"))).toBe(true);
    expect(seafood.last.assistant_text).toMatch(/for seafood that fit no shellfish/);
    const city = await http.web({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: null });
    const street = await city.send("show me street food");
    expect(street.last.result!.offers.length).toBeGreaterThan(0);
    expect(street.last.result!.offers.every((offer) => offer.restaurant.cuisine === "Street Food" && offer.best.veg_type === "veg" && !offer.best.allergens.includes("peanut"))).toBe(true);
  });
});
