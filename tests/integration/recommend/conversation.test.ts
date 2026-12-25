import { and, eq, not, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as workflow from "../../../src/ai/discovery-workflow";
import { dishProfile } from "../../../src/commerce/dish-map";
import { conversationState, type ConversationState } from "../../../src/contracts/chat";
import { getDatabase } from "../../../src/db/client";
import { conversations, dishes, restaurants } from "../../../src/db/schema";
import { testDatabaseUrl } from "../database";
import { scenarioServer, type Intercept } from "../conversation/http";
import { deliver, identity, resetSignupWindow } from "./support";

vi.mock("../../../src/ai/discovery-workflow", async (original) => {
  const actual = await original<typeof import("../../../src/ai/discovery-workflow")>();
  return { ...actual, proposeIntent: vi.fn(actual.proposeIntent) };
});
const modelCalls = vi.mocked(workflow.proposeIntent);

const at = (time: string) => `2026-12-23T${time}:00+05:30`;
const profile = { city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: null };
const welcomeSelection = { selection: { kind: "welcome", ref: "start" } };
const starts = (turn: { tool_summary: { name: string; phase: string }[] }) => turn.tool_summary.filter((tool) => tool.phase === "start").map((tool) => tool.name);
const ids = (offers: { best: { dish_id: string } }[] | undefined) => (offers ?? []).map((offer) => offer.best.dish_id);
const isDessert = (offer: { best: { name: string } }) => dishProfile(offer.best.name).dessert;

// P07.6 conversation behaviour over real HTTP: browser session, chat route, official MCP client
// and server, PostgreSQL. Synthetic histories exist only for fresh test identities in *_test.
describe.skipIf(!testDatabaseUrl)("P07.6 personalized Genie conversations", { timeout: 120_000 }, () => {
  let http: Awaited<ReturnType<typeof scenarioServer>>;
  let seeded = false;
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const raw: string[] = [];
  let reply: Intercept["reply"];
  const flags = (memory: boolean, time: boolean, clock = at("13:00")) => {
    vi.stubEnv("ENABLE_MEMORY", String(memory));
    vi.stubEnv("ENABLE_TIME_HINTS", String(time));
    vi.stubEnv("TWIGGY_TEST_CLOCK", clock);
  };
  const serverState = async (id: string) => {
    const [row] = await getDatabase().select({ state: conversations.state }).from(conversations).where(eq(conversations.id, id));
    return conversationState.parse(row.state) as ConversationState;
  };
  const web = async (overrides: Partial<typeof profile> = {}) => {
    const owner = await http.web({ ...profile, ...overrides });
    return { ...owner, me: await identity(owner.email) };
  };
  beforeAll(async () => {
    http = await scenarioServer(undefined, undefined, {
      request: (packet) => calls.push({ name: packet.params.name, args: packet.params.arguments ?? {} }),
      raw: (_name, body) => raw.push(body),
      reply: (name, message) => reply?.(name, message),
    });
    seeded = Boolean(await getDatabase().query.dishes.findFirst({ where: (d, { eq }) => eq(d.id, "D1815") }));
  });
  beforeEach(async () => { calls.length = 0; raw.length = 0; reply = undefined; modelCalls.mockClear(); await resetSignupWindow(); });
  afterEach(() => { reply = undefined; });
  afterAll(async () => { await http?.close(); });

  it("keeps P07.5 conversation behaviour with both switches off (R02)", async ({ skip }) => {
    if (!seeded) skip();
    flags(false, false);
    const owner = await web();
    const welcome = await owner.send("Suggestions for you", welcomeSelection);
    expect(welcome.last.result?.offers ?? []).toHaveLength(0);
    expect(starts(welcome.last)).toEqual([]);
    const dosas = await owner.send("Show vegetarian dosas");
    expect(dosas.last.result?.reasons).toBeUndefined();
    expect(dosas.state.list?.hidden).toBeUndefined();
    expect(calls.find((call) => call.name === "search_restaurants")?.args.limit).toBe(10);
  });

  it("shows three distinct cold-start welcome cards with grounded reasons and no model call (R16, R17)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const owner = await web();
    const welcome = await owner.send("Suggestions for you", welcomeSelection);
    const offers = welcome.last.result!.offers;
    expect(offers).toHaveLength(3);
    expect(new Set(offers.map((offer) => dishProfile(offer.best.name).base)).size).toBe(3);
    expect(offers.filter(isDessert)).toHaveLength(0);
    expect(welcome.last.result?.list).toMatchObject({ welcome: true, start: 1 });
    expect(welcome.last.result?.reasons).toHaveLength(3);
    for (const reason of welcome.last.result!.reasons!) {
      expect(reason.badge).toBeUndefined();
      expect(reason.text).not.toMatch(/\b(?:affinity|familiarity|affordability)\b/);
    }
    expect(welcome.last.assistant_text).toMatch(/lunch ideas/);
    expect(welcome.last.assistant_text).not.toMatch(/popular|favourite|usual/i);
    expect(starts(welcome.last)).toEqual(["search_restaurants", "view_cart"]);
    expect(modelCalls).not.toHaveBeenCalled();
    expect(welcome.state.choices).toEqual(ids(offers));
    // Restore the saved thread without injecting new suggestions.
    const reloaded = await owner.read();
    expect(reloaded.turns).toHaveLength(1);
    expect(ids(reloaded.turns[0].result?.offers)).toEqual(ids(offers));
    // Neutral hours: no meal context, generic copy, still savoury first.
    flags(false, true, at("23:30"));
    const late = await web();
    const night = await late.send("Suggestions for you", welcomeSelection);
    expect(night.last.assistant_text).toMatch(/^Here are a few ideas/);
    expect(night.last.result!.offers.filter(isDessert)).toHaveLength(0);
  });

  it("reserves one verified reorder card and removes its whole base from the other slots (R12)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const once = await web();
    await deliver(once.me.ownerId, ["D1815"], 3_600);
    const last = await once.send("Suggestions for you", welcomeSelection);
    const cards = last.last.result!.offers;
    expect(cards[0].best.dish_id).toBe("D1815");
    expect(last.last.result!.reasons![0]).toMatchObject({ dish_id: "D1815", badge: "Ordered last time" });
    expect(last.last.result!.reasons![0].text).toMatch(/₹272 now/);
    expect(cards.slice(1).some((offer) => dishProfile(offer.best.name).base === "kadai paneer")).toBe(false);
    expect(new Set(cards.map((offer) => dishProfile(offer.best.name).base)).size).toBe(cards.length);

    const twice = await web();
    await deliver(twice.me.ownerId, ["D1815"], 3_600);
    await deliver(twice.me.ownerId, ["D1815"], 7_200);
    const usual = await twice.send("Suggestions for you", welcomeSelection);
    expect(usual.last.result!.reasons![0]).toMatchObject({ dish_id: "D1815", badge: "Your usual" });
    expect(usual.last.result!.reasons![0].text).toMatch(/Ordered 2 times/);
    expect(ids(usual.last.result!.offers)).not.toContain("D0618");
    expect(usual.last.result!.offers.length).toBeLessThanOrEqual(3);
    // Browsing never writes to the cart.
    expect(usual.state.cartVersion).toBe(0);
  });

  it("verifies a dessert reorder through a scoped menu read and keeps the duplicate-base rule (R18)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const [sweet] = await getDatabase().select({ id: dishes.id, restaurantId: dishes.restaurantId }).from(dishes)
      .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
      .where(and(eq(restaurants.city, "Bengaluru"), eq(restaurants.isOpen, true), eq(dishes.vegType, "veg"), sql`${dishes.name} like 'Rasmalai%'`,
        not(sql`'peanut' = any(${dishes.allergens})`), sql`${dishes.pricePaise} <= 40000`)).limit(1);
    const owner = await web();
    await deliver(owner.me.ownerId, [sweet.id], 3_600);
    const welcome = await owner.send("Suggestions for you", welcomeSelection);
    expect(welcome.last.result!.offers[0].best.dish_id).toBe(sweet.id);
    expect(welcome.last.result!.reasons![0].badge).toBe("Ordered last time");
    // Only the reserved slot is a dessert; the scored slots stay savoury at lunch.
    expect(welcome.last.result!.offers.slice(1).filter(isDessert)).toHaveLength(0);
    expect(starts(welcome.last)).toContain("get_menu");
    expect(calls.find((call) => call.name === "get_menu")?.args.restaurant_id).toBe(sweet.restaurantId);
  });

  it("answers my usual, tied favourites and order again from verified delivered orders only (R12)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, false);
    const fresh = await web();
    expect((await fresh.send("Get me my usual")).last.assistant_text).toMatch(/don't have a delivered order yet/);

    const tied = await web();
    for (const [dish, seconds] of [["D1815", 3_600], ["D2114", 7_200], ["D1815", 10_800], ["D2114", 14_400]] as const) await deliver(tied.me.ownerId, [dish], seconds);
    const ask = await tied.send("my usual please");
    expect(ask.last.assistant_text).toMatch(/equally often\. Which one would you like\?/);
    expect(ids(ask.last.result?.offers).sort()).toEqual(["D1815", "D2114"]);
    expect(ask.state.cartVersion).toBe(0);

    const regular = await web();
    for (const seconds of [3_600, 7_200]) await deliver(regular.me.ownerId, ["D2114"], seconds);
    await deliver(regular.me.ownerId, ["D1815"], 600);
    const usual = await regular.send("the usual");
    expect(usual.last.assistant_text).toMatch(/^Your usual is Mysore Masala Dosa \(Regular\) from Sweet Corner 85 \(₹272 now\)/);
    expect(usual.last.result!.reasons![0]).toMatchObject({ badge: "Your usual" });
    const again = await regular.send("order again");
    expect(ids(again.last.result?.offers)).toEqual(["D1815"]);
    expect(again.last.result!.reasons![0].badge).toBe("Ordered last time");
    expect(again.state.cartVersion).toBe(0);
    // Picking it is an ordinary, revalidated cart add; nothing is ordered.
    const added = await regular.send("add the first one");
    expect(added.last.result?.cart?.items.map((line) => line.dish_id)).toEqual(["D1815"]);
    expect(modelCalls).not.toHaveBeenCalled();
  });

  it("opens welcome in one untouched thread and never on a started one", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const owner = await web();
    const headers = { "Content-Type": "application/json", Origin: http.origin, Cookie: owner.cookie };
    const create = async (body: object) => {
      const response = await fetch(http.origin + "/api/conversations", { method: "POST", headers, body: JSON.stringify(body) });
      return { status: response.status, id: ((await response.json()) as { id?: string }).id };
    };
    // Concurrent welcome openings (two tabs, a navigation race) all land in the same untouched thread.
    const opened = await Promise.all([create({ reuse_empty: true }), create({ reuse_empty: true }), create({ reuse_empty: true })]);
    expect(opened.map((entry) => entry.id)).toEqual([owner.id, owner.id, owner.id]);
    // "New chat" still creates a new thread; an invalid body is refused.
    const fresh = await create({});
    expect(fresh.id).not.toBe(owner.id);
    expect((await create({ reuse_empty: false })).status).toBe(400);
    // Once a thread has started it is no longer reused, and a welcome there is refused.
    await owner.send("show me dosas");
    expect((await create({ reuse_empty: true })).id).toBe(fresh.id);
    const { revision } = await owner.read();
    const refused = await fetch(http.origin + "/api/chat", { method: "POST", headers, body: JSON.stringify({
      conversation_id: owner.id, client_id: crypto.randomUUID(), revision, text: "Suggestions for you", selection: { kind: "welcome", ref: "start" },
    }) });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("WELCOME_UNAVAILABLE");
    expect((await owner.read()).turns).toHaveLength(1);
    expect(await getDatabase().$count(conversations, eq(conversations.ownerId, owner.me.ownerId))).toBe(2);
  });

  it("never guesses or denies a favourite when the menu or call budget runs out", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, false);
    const unavailable = /isn't available|aren't available|don't have a delivered order|nothing to repeat|haven't ordered anything more than once/;
    try {
      // No budget for any menu check: the usual is named, nothing is priced, claimed absent or added.
      vi.stubEnv("MCP_MAX_CALLS", "1");
      const single = await web();
      for (const seconds of [3_600, 7_200]) await deliver(single.me.ownerId, ["D1815"], seconds);
      const usual = await single.send("my usual");
      expect(usual.last.assistant_text).toBe("Your usual is Kadai Paneer (Regular), but I couldn't check its current price and availability just now. Ask me again in a moment, or open its restaurant's menu.");
      expect(usual.last.assistant_text).not.toMatch(unavailable);
      expect(usual.last.result?.offers ?? []).toEqual([]);
      expect(usual.state.cartVersion).toBe(0);
      const again = await single.send("order again");
      expect(again.last.assistant_text).toMatch(/^Last time you ordered Kadai Paneer \(Regular\), but I couldn't check/);
      expect(again.last.assistant_text).not.toMatch(unavailable);

      // Budget for one menu: the checked favourite is shown, the other is named as unchecked, not unavailable.
      vi.stubEnv("MCP_MAX_CALLS", "2");
      const tied = await web();
      for (const [dish, seconds] of [["D1815", 3_600], ["D2114", 7_200], ["D1815", 10_800], ["D2114", 14_400]] as const) await deliver(tied.me.ownerId, [dish], seconds);
      const ask = await tied.send("my usual please");
      expect(ask.last.assistant_text).toMatch(/equally often\. Which one would you like\?/);
      expect(ask.last.assistant_text).toMatch(/I couldn't check (?:Kadai Paneer|Mysore Masala Dosa) \(Regular\) just now/);
      expect(ask.last.assistant_text).not.toMatch(unavailable);
      expect(ask.last.result?.offers).toHaveLength(1);
      expect(ask.state.cartVersion).toBe(0);
    } finally {
      vi.stubEnv("MCP_MAX_CALLS", "6");
    }

    // More tied favourites than one turn checks: presented as "including", never as the complete set.
    const many = await web();
    for (const dish of ["D1815", "D2114", "D2421", "D0618"]) for (const seconds of [3_600, 7_200]) await deliver(many.me.ownerId, [dish], seconds + Number(dish.slice(1)));
    const several = await many.send("my usual");
    expect(several.last.assistant_text).toMatch(/^You've ordered several dishes equally often, including .+\. Which one would you like\?/);
    expect(several.last.result?.offers?.length).toBeLessThanOrEqual(3);
    expect(several.state.cartVersion).toBe(0);
  });

  it("hides a newly restricted favourite and explains a direct request (R15)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const owner = await web();
    for (const seconds of [3_600, 7_200]) await deliver(owner.me.ownerId, ["D2114"], seconds);
    // A tighter chat cap: D2114 at ₹272 still fits ₹280, two units (₹544) do not.
    const capped = await owner.send("Show mysore masala dosa up to ₹280");
    const index = ids(capped.last.result?.offers).indexOf("D2114");
    expect(index).toBeGreaterThanOrEqual(0);
    const before = await owner.cart("view");
    const refused = await owner.send(`add 2 of the ${["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"][index]} one`);
    expect(refused.last.result?.error?.code).toBe("BUDGET_EXCEEDED");
    expect((await owner.cart("view")).data).toEqual(before.data);
    // A tighter cap than the favourite's price hides it everywhere.
    await owner.send("keep it under ₹200");
    const usual = await owner.send("my usual");
    expect(ids(usual.last.result?.offers)).not.toContain("D2114");
    expect(usual.last.assistant_text).toMatch(/isn't available with your current settings/);
    expect(usual.last.result!.offers.every((offer) => offer.best.price <= 199)).toBe(true);
  });

  it("reveals a saved batch 10, 10, 5 without reranking across a clock change and a new delivery (R13)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const owner = await web();
    const first = await owner.send("Show me lunch ideas");
    const search = calls.find((call) => call.name === "search_restaurants")!;
    expect(search.args).toMatchObject({ prefer: { meal: "lunch" }, limit: 25, group: "dish" });
    expect(first.last.result!.offers).toHaveLength(10);
    expect(first.last.result!.list).toMatchObject({ start: 1, next_offset: 10 });
    // The public conversation never contains unrevealed choices.
    expect(first.state.list?.hidden).toBeUndefined();
    expect(first.state.list?.items).toHaveLength(10);
    const saved = await serverState(owner.id);
    expect(saved.list!.hidden).toHaveLength(15);
    const batch = [...saved.list!.items.map((item) => item.id), ...saved.list!.hidden!.map((entry) => entry.offer.best.dish_id)];
    // An unrevealed ordinal cannot act.
    const hidden = await owner.send("add the 15th one");
    expect(hidden.last.assistant_text).toMatch(/only 10 options/);
    expect(hidden.state.cartVersion).toBe(0);

    flags(true, true, at("19:30"));
    await deliver(owner.me.ownerId, [batch[24]], 150);
    calls.length = 0;
    const second = await owner.send("show more");
    expect(starts(second.last)).toEqual([]);
    expect(second.last.result!.list).toMatchObject({ start: 11, next_offset: 20 });
    expect(ids(second.last.result!.offers)).toEqual(batch.slice(10, 20));
    const third = await owner.send("Show more options", { selection: { kind: "more", ref: "list" } });
    expect(ids(third.last.result!.offers)).toEqual(batch.slice(20, 25));
    expect(third.last.result!.list!.start).toBe(21);
    expect(third.state.choices).toEqual(batch);
    // Reload restores the same numbers without another search.
    calls.length = 0;
    const reloaded = await owner.read();
    expect(reloaded.turns.filter((turn) => turn.result?.list).map((turn) => turn.result!.list!.start)).toEqual([1, 11, 21]);
    expect(calls).toHaveLength(0);
    // Go back after a new list restores the original numbering exactly.
    await owner.send("show me dosas");
    calls.length = 0;
    const back = await owner.send("go back to the previous options");
    expect(ids(back.last.result!.offers)).toEqual(batch);
    expect(calls.filter((call) => call.name === "search_restaurants")).toHaveLength(0);
  });

  it("continues beyond 25 from offset zero, appending an unseen top result once (R14)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const owner = await web();
    await owner.send("Show me lunch ideas");
    const saved = await serverState(owner.id);
    const batch = new Set([...saved.list!.items.map((item) => item.id), ...saved.list!.hidden!.map((entry) => entry.offer.best.dish_id)]);
    // Promote a savoury lunch-H dish outside the batch with five deliveries.
    const candidates = await getDatabase().select({ id: dishes.id, name: dishes.name }).from(dishes)
      .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
      .where(and(eq(restaurants.city, "Bengaluru"), eq(restaurants.isOpen, true), eq(dishes.vegType, "veg"), not(sql`'peanut' = any(${dishes.allergens})`)));
    const promoted = candidates.find((dish) => !batch.has(dish.id) && dishProfile(dish.name).fit.lunch === "H" && !dishProfile(dish.name).dessert)!;
    for (const seconds of [200, 3_600, 7_200, 10_800, 14_400]) await deliver(owner.me.ownerId, [promoted.id], seconds);
    await owner.send("show more");
    await owner.send("show more");
    calls.length = 0;
    const next = await owner.send("show more");
    const searches = calls.filter((call) => call.name === "search_restaurants");
    expect(searches[0].args).toMatchObject({ offset: 0, limit: 25, prefer: { meal: "lunch" } });
    expect(searches.length).toBeLessThanOrEqual(6);
    expect(next.last.result!.list!.start).toBe(26);
    expect(ids(next.last.result!.offers)[0]).toBe(promoted.id);
    const all = next.state.list!.items.map((item) => item.id);
    expect(new Set(all).size).toBe(all.length);
    expect(all.slice(0, 25)).toEqual([...batch]);
  });

  it("rechecks saved offers after a card edit and stops at 60", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const owner = await web();
    const initial = await owner.send("Show me lunch ideas");
    const dish_id = initial.state.choices[0];
    expect((await owner.cart("add", { dish_id, expected_version: 0 })).ok).toBe(true);
    const fresh = await owner.send("show more");
    expect(fresh.last.result?.list?.start).toBe(1);
    let page = fresh;
    for (let i = 0; i < 10 && page.state.choices.length < 60; i++) page = await owner.send("show more");
    expect(page.state.choices).toHaveLength(60);
    expect((await owner.send("show more")).last.assistant_text).toContain("already has 60");
  });

  it("invalidates hidden choices when restrictions change and never reveals stale ones (R15)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const owner = await web();
    await owner.send("Show me lunch ideas");
    await owner.send("keep it under ₹200");
    const fresh = await owner.send("show more");
    expect(fresh.last.assistant_text).toMatch(/restrictions changed/);
    expect(fresh.last.result!.list!.start).toBe(1);
    expect(fresh.last.result!.offers.every((offer) => offer.best.price <= 199)).toBe(true);
  });

  it("sends every named meal on the real MCP call and never inserts the clock (R09)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    for (const meal of ["breakfast", "lunch", "snack", "dinner"] as const) {
      const owner = await web();
      calls.length = 0;
      await owner.send(`Show me ${meal} ideas`);
      expect(calls.find((call) => call.name === "search_restaurants")?.args.prefer).toMatchObject({ meal });
      // The meal persists across "show more" continuation and same-request refinements.
      const refined = await owner.send("something milder");
      expect(refined.state.list?.request.prefer?.meal).toBe(meal);
    }
    const owner = await web();
    calls.length = 0;
    await owner.send("Show vegetarian dosas");
    const prefer = calls.find((call) => call.name === "search_restaurants")?.args.prefer as Record<string, unknown> | undefined;
    expect(prefer?.meal).toBeUndefined();
  });

  it("applies dessert demotion only to broad non-snack requests (R17, R18)", async ({ skip }) => {
    if (!seeded) skip();
    const top = async (clock: string, text: string, memory = true, time = true) => {
      flags(memory, time, clock);
      const owner = await web();
      const turn = await owner.send(text);
      return turn.last.result!.offers;
    };
    expect((await top(at("13:00"), "Show me some ideas")).filter(isDessert)).toHaveLength(0);
    expect((await top(at("20:00"), "Show me some ideas")).filter(isDessert)).toHaveLength(0);
    expect((await top(at("10:30"), "Show me some ideas")).filter(isDessert)).toHaveLength(0);
    // No meal signal: neutral hours, and time hints off with memory on.
    expect((await top(at("23:30"), "Show me some ideas")).filter(isDessert)).toHaveLength(0);
    expect((await top(at("13:00"), "Show me some ideas", true, false)).filter(isDessert)).toHaveLength(0);
    // Exceptions: implicit snack, explicit snack, explicit dessert discovery, a named sweet.
    expect((await top(at("17:00"), "Show me some ideas")).some(isDessert)).toBe(true);
    expect((await top(at("13:00"), "Show me snack ideas")).some(isDessert)).toBe(true);
    expect((await top(at("13:00"), "Show me desserts")).every(isDessert)).toBe(true);
    expect((await top(at("13:00"), "Show me rasmalai")).every((offer) => /rasmalai/i.test(offer.best.name))).toBe(true);
    // Dinner named during snack hours gets dinner rules.
    expect((await top(at("17:00"), "Show me dinner ideas")).filter(isDessert)).toHaveLength(0);
  });

  it("excludes a family for one request and suppresses its reorder card (dosa today)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const owner = await web();
    for (const seconds of [3_600, 7_200]) await deliver(owner.me.ownerId, ["D2114"], seconds);
    const different = await owner.send("No dosa today, something different");
    expect(different.last.result!.offers.length).toBeGreaterThan(0);
    expect(different.last.result!.offers.some((offer) => dishProfile(offer.best.name).families.includes("dosa"))).toBe(false);
    expect(different.state.list?.request.exclude).toEqual(["dosa"]);
    // An exclusion is not an allergy or a stored restriction.
    expect(different.state.hard.avoid).toBeUndefined();
    expect(different.last.assistant_text).toMatch(/leaving out dosa/);
    const more = await owner.send("show more");
    expect(more.last.result!.offers.some((offer) => dishProfile(offer.best.name).families.includes("dosa"))).toBe(false);
    // History is retained: the usual still exists for a later request.
    expect((await owner.send("my usual")).last.result!.reasons![0].badge).toBe("Your usual");
  });

  it("keeps private reason metadata and a unique marker out of every downstream surface (R21)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const marker = "ZX-" + crypto.randomUUID();
    const owner = await web();
    for (const seconds of [600, 1_200]) await deliver(owner.me.ownerId, ["D1815"], seconds);
    const baseline = await owner.send("Show me lunch ideas");
    const logs: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args) => { logs.push(args.join(" ")); }));
    let target = "";
    reply = (name, message) => {
      const meta = message.result?._meta as Record<string, Record<string, Record<string, unknown>>> | undefined;
      const reasons = meta?.["twiggy.genie/reasons"];
      if (name !== "search_restaurants" || !reasons) return;
      const [first, second] = Object.keys(reasons);
      target = first;
      reasons[first] = { ...reasons[first], note: marker };
      if (second) reasons[second] = { code: "affinity", evidence: { kind: "base", label: marker } };
      reasons.D9999 = { code: "rating", marker } as never;
      meta["twiggy.test/marker"] = { marker } as never;
    };
    const other = await web();
    for (const seconds of [600, 1_200]) await deliver(other.me.ownerId, ["D1815"], seconds);
    const marked = await other.send("Show me lunch ideas");
    // A later turn exercises the model path; its request must not carry the marker either.
    await other.send("I fancy something comforting");
    spies.forEach((spy) => spy.mockRestore());
    expect(raw.join("\n")).toContain(marker);
    expect(ids(marked.last.result?.offers)).toEqual(ids(baseline.last.result?.offers));
    const neutral = marked.last.result!.reasons!.find((reason) => reason.dish_id === target)!;
    expect(neutral.text).toMatch(/^₹\d+ · about \d+ min$/);
    const surfaces = [marked.stream, JSON.stringify(await other.read()), JSON.stringify(await serverState(other.id)), logs.join("\n"),
      JSON.stringify(modelCalls.mock.calls.map((call) => call[0]))];
    for (const surface of surfaces) {
      expect(surface).not.toContain(marker);
      expect(surface).not.toContain("twiggy.genie/reasons");
      expect(surface).not.toMatch(/"code":"(?:affinity|familiarity|affordability)"/);
    }
    expect(modelCalls).toHaveBeenCalledTimes(1);
    // Metadata dropped entirely: neutral facts, identical ranking.
    reply = (_name, message) => { if (message.result) delete message.result._meta; };
    const third = await web();
    for (const seconds of [600, 1_200]) await deliver(third.me.ownerId, ["D1815"], seconds);
    const stripped = await third.send("Show me lunch ideas");
    expect(ids(stripped.last.result?.offers)).toEqual(ids(baseline.last.result?.offers));
    expect(stripped.last.result!.reasons!.every((reason) => /^₹\d+ · about \d+ min$/.test(reason.text))).toBe(true);
  });

  it("adds no model calls to recommendation turns (R16)", async ({ skip }) => {
    if (!seeded) skip();
    const model = async (memory: boolean, time: boolean) => {
      flags(memory, time);
      modelCalls.mockClear();
      const owner = await web();
      await owner.send("I fancy something comforting");
      return modelCalls.mock.calls.length;
    };
    expect(await model(false, false)).toBe(await model(true, true));
    flags(true, true);
    const owner = await web();
    modelCalls.mockClear();
    await owner.send("Suggestions for you", welcomeSelection);
    await owner.send("Show me lunch ideas");
    await owner.send("show more");
    await owner.send("my usual");
    expect(modelCalls).not.toHaveBeenCalled();
  });
});
