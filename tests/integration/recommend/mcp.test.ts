import { sql } from "drizzle-orm";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { dishProfile, fitRank } from "../../../src/commerce/dish-map";
import { getDatabase } from "../../../src/db/client";
import * as history from "../../../src/memory/history";
import { testDatabaseUrl } from "../database";
import { scenarioServer } from "../conversation/http";
import { deliver, genieToken, identity, personalToken, search } from "./support";

vi.mock("../../../src/memory/history", async (original) => {
  const actual = await original<typeof import("../../../src/memory/history")>();
  return { ...actual, loadDeliveredHistory: vi.fn(actual.loadDeliveredHistory) };
});
const historyReads = vi.mocked(history.loadDeliveredHistory);

const at = (time: string) => `2026-12-23T${time}:00+05:30`;
const profile = { city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: null };
const broad = { filters: {}, group: "dish" as const, limit: 25 };
const historyCodes = new Set(["affinity", "spice", "familiarity"]);

// P07.6 credential-specific ranking over the real HTTP MCP endpoint and seeded catalogue.
describe.skipIf(!testDatabaseUrl)("P07.6 recommendation ranking over MCP", { timeout: 90_000 }, () => {
  let http: Awaited<ReturnType<typeof scenarioServer>>;
  let seeded = false;
  const flags = (memory: boolean, time: boolean, clock = at("13:00")) => {
    vi.stubEnv("ENABLE_MEMORY", String(memory));
    vi.stubEnv("ENABLE_TIME_HINTS", String(time));
    vi.stubEnv("TWIGGY_TEST_CLOCK", clock);
  };
  const webOwner = async () => {
    const owner = await http.web(profile);
    return identity(owner.email);
  };
  beforeAll(async () => {
    http = await scenarioServer();
    seeded = Boolean(await getDatabase().query.dishes.findFirst({ where: (d, { eq }) => eq(d.id, "D1815") }));
  });
  beforeEach(() => { historyReads.mockClear(); });
  afterAll(async () => { await http?.close(); });

  it("advertises and validates the optional search-only meal in both protocol modes (R20)", async ({ skip }) => {
    if (!seeded) skip();
    const me = await webOwner();
    const bearer = await personalToken(me);
    for (const mode of ["legacy", "auto"] as const) {
      const client = new Client({ name: "r20", version: "0" }, { versionNegotiation: { mode } });
      await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", http.origin), { requestInit: { headers: { Authorization: "Bearer " + bearer } } }));
      const { tools } = await client.listTools();
      const searchTool = tools.find((tool) => tool.name === "search_restaurants")!;
      const prefer = (searchTool.inputSchema.properties as Record<string, { properties: Record<string, { enum?: string[] }> }>).prefer;
      expect(prefer.properties.meal.enum).toEqual(["breakfast", "lunch", "snack", "dinner"]);
      const menu = tools.find((tool) => tool.name === "get_menu")!;
      expect(JSON.stringify(menu.inputSchema)).not.toContain("breakfast");
      for (const tool of tools.filter((entry) => !["search_restaurants"].includes(entry.name))) expect(JSON.stringify(tool.inputSchema)).not.toContain("\"meal\"");
      for (const meal of ["brunch", null, 3, "Dinner"]) {
        const rejected = await client.callTool({ name: "search_restaurants", arguments: { prefer: { meal } } });
        expect(rejected.isError).toBe(true);
      }
      expect((await client.callTool({ name: "search_restaurants", arguments: { prefer: { meal: "lunch", mood: "happy" } } })).isError).toBe(true);
      expect((await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R085", prefer: { meal: "lunch" } } })).isError).toBe(true);
      for (const meal of ["breakfast", "lunch", "snack", "dinner"]) {
        const accepted = await client.callTool({ name: "search_restaurants", arguments: { prefer: { meal }, group: "dish" } });
        expect(accepted.isError).toBeFalsy();
      }
      const plain = await client.callTool({ name: "search_restaurants", arguments: {} });
      expect(Object.keys((plain.structuredContent as { data: object }).data).sort()).toEqual(["matches", "matching", "next_offset"]);
      expect(plain._meta?.["twiggy.genie/reasons"]).toBeUndefined();
      await client.close();
    }
  });

  it("keeps evaluation on P07.5 across clocks, history and flags, and personal tokens with both flags off (R01)", async ({ skip }) => {
    if (!seeded) skip();
    const me = await webOwner();
    const personal = await personalToken(me);
    const evaluation = await http.owner("Bengaluru", "veg", ["peanut"]);
    const capture = async (bearer: string) => {
      const first = await search(http.origin, bearer, { ...broad, limit: 10 });
      const second = await search(http.origin, bearer, { ...broad, limit: 10, offset: 10 });
      const restaurant = await search(http.origin, bearer, { filters: { query: "dosa" }, limit: 10 });
      return { first: first.ids, next: first.output.data!.next_offset, second: second.ids, restaurant: restaurant.ids, reasons: [first.reasons, second.reasons, restaurant.reasons] };
    };
    flags(false, false);
    const baseline = await capture(personal);
    expect(baseline.first).toHaveLength(10);
    expect(await capture(evaluation.bearer)).toEqual(baseline);
    for (const [memory, time, clock] of [[true, true, at("13:00")], [true, true, at("17:00")], [false, true, at("10:30")]] as const) {
      flags(memory, time, clock);
      expect(await capture(evaluation.bearer)).toEqual(baseline);
    }
    await deliver(me.ownerId, ["D1815"], 3_600);
    await deliver(me.ownerId, ["D1815"], 7_200);
    // Personal tokens keep P07.5 with both features off, whatever the clock or history.
    for (const clock of [at("10:30"), at("19:30")]) {
      flags(false, false, clock);
      expect(await capture(personal)).toEqual(baseline);
    }
    flags(true, true, at("19:30"));
    expect(await capture(evaluation.bearer)).toEqual(baseline);
    expect(baseline.reasons).toEqual([undefined, undefined, undefined]);
    expect(historyReads).not.toHaveBeenCalled();
  });

  it("switches signed-in Genie ranking by flag and verified credential only (R02)", async ({ skip }) => {
    if (!seeded) skip();
    const me = await webOwner();
    const genie = () => genieToken(me);
    const personal = await personalToken(me);
    flags(false, false);
    const control = await search(http.origin, personal, broad);
    // Both off: identical to P07.5, no history read, no private reasons.
    for (const clock of [at("10:30"), at("17:00")]) {
      flags(false, false, clock);
      const off = await search(http.origin, await genie(), broad);
      expect(off.ids).toEqual(control.ids);
      expect(off.reasons).toBeUndefined();
    }
    expect(historyReads).not.toHaveBeenCalled();

    // Time only: the clock changes ranking; history is never read.
    flags(false, true, at("10:30"));
    const morning = await search(http.origin, await genie(), broad);
    flags(false, true, at("17:00"));
    const evening = await search(http.origin, await genie(), broad);
    expect(morning.ids).not.toEqual(evening.ids);
    expect(new Set(morning.ids.concat(evening.ids)).size).toBeGreaterThan(0);
    expect(morning.reasons).toBeDefined();
    await deliver(me.ownerId, ["D1815"], 3_600);
    await deliver(me.ownerId, ["D1815"], 7_200);
    expect((await search(http.origin, await genie(), broad)).ids).toEqual(evening.ids);
    expect(historyReads).not.toHaveBeenCalled();

    // Memory only: history changes ranking; the clock does not.
    flags(true, false, at("10:30"));
    const remembered = await search(http.origin, await genie(), broad);
    flags(true, false, at("17:00"));
    expect((await search(http.origin, await genie(), broad)).ids).toEqual(remembered.ids);
    expect(historyReads).toHaveBeenCalledTimes(2);
    expect(Object.values(remembered.reasons ?? {}).some((reason) => historyCodes.has(reason.code))).toBe(true);
    // Both on: cuisine and clock together still return only eligible, open, veg, peanut-free offers.
    flags(true, true, at("13:00"));
    const both = await search(http.origin, await genie(), broad);
    expect(both.output.data!.matches.every((offer) => offer.restaurant.is_open && offer.best.veg_type === "veg" && !offer.best.allergens.includes("peanut"))).toBe(true);
    expect(new Set(both.ids)).toEqual(new Set(both.ids));
    expect(both.output.data!.matching).toBe(control.output.data!.matching);

    // A credential that is not a valid bearer fails authentication before any ranking.
    await expect(search(http.origin, "tg_genie_" + "x".repeat(43), broad)).rejects.toThrow();
  });

  it("counts an order from 150 seconds, never cancelled orders, and only the owner's own (R03)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, false);
    const cold = await webOwner();
    const coldIds = (await search(http.origin, await genieToken(cold), broad)).ids;

    const pending = await webOwner();
    // HTTP scheduling may take more than a second. The precise 149/150
    // transition is separately exercised with controlled time in order-events.test.ts.
    const id = await deliver(pending.ownerId, ["D1815"], 120);
    const db = getDatabase();
    const [boundary] = (await db.execute<{ early: string; exact: string }>(sql`
      select (placed_at + interval '149 seconds')::text as early,
             (placed_at + interval '150 seconds')::text as exact from orders where id = ${id}
    `)).rows;
    expect(await history.loadDeliveredHistory(db, pending.ownerId, boundary.early)).toHaveLength(0);
    expect(await history.loadDeliveredHistory(db, pending.ownerId, boundary.exact)).toHaveLength(1);
    const early = await search(http.origin, await genieToken(pending), broad);
    expect(early.ids).toEqual(coldIds);
    expect(Object.values(early.reasons ?? {}).some((reason) => historyCodes.has(reason.code))).toBe(false);

    const cancelled = await webOwner();
    for (const seconds of [3_600, 7_200, 10_800]) await deliver(cancelled.ownerId, ["D1815"], seconds, { cancelled: true });
    expect((await search(http.origin, await genieToken(cancelled), broad)).ids).toEqual(coldIds);

    const delivered = await webOwner();
    for (const seconds of [150, 3_600, 7_200, 10_800, 14_400]) await deliver(delivered.ownerId, ["D1815"], seconds);
    const warm = await search(http.origin, await genieToken(delivered), broad);
    expect(warm.ids).not.toEqual(coldIds);
    expect(warm.ids[0]).toBe("D1815");
    expect(warm.reasons?.D1815?.code).toBe("affinity");

    // A second owner with the identical profile sees no trace of the first owner's history.
    const other = await webOwner();
    expect((await search(http.origin, await genieToken(other), broad)).ids).toEqual(coldIds);
  });

  it("orders a named meal H, M, L deterministically across clocks for evaluation callers (R09, R20)", async ({ skip }) => {
    if (!seeded) skip();
    const me = await webOwner();
    const personal = (await http.owner("Bengaluru", "veg", ["peanut"])).bearer;
    const named = { ...broad, prefer: { meal: "dinner" as const } };
    flags(true, true, at("10:30"));
    const morning = await search(http.origin, personal, named);
    flags(true, true, at("23:30"));
    const night = await search(http.origin, personal, named);
    expect(morning.ids).toEqual(night.ids);
    expect(morning.reasons).toBeUndefined();
    const ranks = morning.output.data!.matches.map((offer) => fitRank[dishProfile(offer.best.name).fit.dinner]);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    // Same eligible set as the omitted-meal search.
    flags(false, false);
    const omitted = await search(http.origin, personal, { ...broad, limit: 25 });
    expect(morning.output.data!.matching).toBe(omitted.output.data!.matching);
    // A named dish stays searchable with any meal, and closed restaurants stay excluded.
    const rasmalai = await search(http.origin, personal, { filters: { query: "rasmalai" }, group: "dish", limit: 25, prefer: { meal: "breakfast" } });
    expect(rasmalai.ids.length).toBeGreaterThan(0);
    expect(rasmalai.output.data!.matches.every((offer) => offer.restaurant.is_open && /rasmalai/i.test(offer.best.name))).toBe(true);
    expect(historyReads).not.toHaveBeenCalled();

    // Signed-in Genie with time hints on: the named meal overrides the clock (no implicit breakfast points).
    flags(false, true, at("10:30"));
    const genie = await search(http.origin, await genieToken(me), named);
    const savoury = genie.output.data!.matches.filter((offer) => !dishProfile(offer.best.name).dessert);
    const genieRanks = savoury.map((offer) => fitRank[dishProfile(offer.best.name).fit.dinner]);
    expect(genieRanks).toEqual([...genieRanks].sort((a, b) => a - b));
    expect(Object.values(genie.reasons ?? {}).some((reason) => reason.code === "meal")).toBe(false);
  });

  it("sends private reasons only for signed-in Genie dish searches (R21)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, true, at("13:00"));
    const me = await webOwner();
    for (const seconds of [600, 1_200]) await deliver(me.ownerId, ["D1815"], seconds);
    for (const mode of ["auto", "legacy"] as const) {
      const genie = await search(http.origin, await genieToken(me), broad, mode);
      expect(genie.reasons).toBeDefined();
      expect(Object.keys(genie.reasons!).every((id) => genie.ids.includes(id))).toBe(true);
      expect(JSON.stringify(genie.output)).not.toContain("reasons");
      for (const reason of Object.values(genie.reasons!)) expect(["affinity", "spice", "meal", "rating", "speed", "affordability", "familiarity"]).toContain(reason.code);
      // Unrelated protocol metadata is preserved in the modern protocol.
      if (genie.era === "modern") expect(Object.keys(genie.meta!)).toContain("io.modelcontextprotocol/serverInfo");
      const personal = await search(http.origin, await personalToken(me), broad, mode);
      expect(personal.reasons).toBeUndefined();
      const evaluation = await http.owner("Bengaluru", "veg", ["peanut"]);
      expect((await search(http.origin, evaluation.bearer, broad, mode)).reasons).toBeUndefined();
      expect((await search(http.origin, await genieToken(me), { filters: { query: "dosa" }, limit: 10 }, mode)).reasons).toBeUndefined();
      const failed = await search(http.origin, await genieToken(me), { ...broad, filters: { min_spice: 5, max_spice: 1 } }, mode);
      expect(failed.output.ok).toBe(false);
      expect(failed.reasons).toBeUndefined();
    }
  });

  it("removes behavioural signals during a history outage without blocking discovery (R16)", async ({ skip }) => {
    if (!seeded) skip();
    flags(true, false);
    const me = await webOwner();
    for (const seconds of [600, 1_200, 1_800]) await deliver(me.ownerId, ["D1815"], seconds);
    const cold = await webOwner();
    const coldIds = (await search(http.origin, await genieToken(cold), broad)).ids;
    historyReads.mockRejectedValueOnce(new Error("history unavailable"));
    const outage = await search(http.origin, await genieToken(me), broad);
    expect(outage.output.ok).toBe(true);
    expect(outage.ids).toEqual(coldIds);
    expect(Object.values(outage.reasons ?? {}).some((reason) => historyCodes.has(reason.code))).toBe(false);
    // Recovery on the next fresh request.
    expect((await search(http.origin, await genieToken(me), broad)).ids).not.toEqual(coldIds);
  });
});
