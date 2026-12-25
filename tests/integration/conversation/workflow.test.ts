import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { turns } from "../../../src/db/schema";
import { getDatabase } from "../../../src/db/client";
import { testDatabaseUrl } from "../database";
import { readChatStream } from "../../../src/lib/chat-stream";
import { scenarioServer } from "./http";

describe.skipIf(!testDatabaseUrl)("T08 conversational commerce", () => {
  let http: Awaited<ReturnType<typeof scenarioServer>>;
  let delay: (() => Promise<void>) | undefined;
  let dropAdd = false;
  let seeded = false;
  beforeAll(async () => {
    http = await scenarioServer(async name => { if (name === "update_cart_item") await delay?.(); },
      name => dropAdd && name === "add_to_cart");
    seeded = Boolean(await getDatabase().query.dishes.findFirst({ where: (d, { eq }) => eq(d.id, "D2114") }));
  });
  afterAll(async () => { await http?.close(); });

  it("still returns the authoritative cart when a named search has no matches", async () => {
    const owner = await http.owner();
    const reply = await owner.send("Find me an imaginary noodle casserole");
    expect(reply.last.result).toMatchObject({ offers: [], cart: { items: [], total: 0 }, error: null });
    expect(reply.last.tool_summary.filter(event => event.phase === "start").map(event => event.name))
      .toEqual(["search_restaurants", "view_cart"]);
  });

  it("delivers an evaluation preview only to the initiating SSE stream", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.owner();
    await owner.send("Show dosa options");
    const added = await owner.send("Pick the first option");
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
    const web = await http.web({ city: "Bengaluru", diet: "veg", allergens: [] });
    await web.send("Show dosa options");
    await web.send("Pick the first option");
    const reviewed = await web.send("checkout");
    expect(reviewed.state.reviewId).toBeTruthy();
    expect(/eval_review|confirmation_id/.test(reviewed.stream)).toBe(false);
  });

  it("reconciles a lost HTTP write response on reload and never resubmits the add", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.owner();
    const search = await owner.send("Show dosa options");
    const request = { conversation_id: owner.id, client_id: crypto.randomUUID(), revision: search.revision, text: "Pick the first option" };
    dropAdd = true;
    try {
      expect(await (await http.post("/api/chat", request, owner.bearer)).text()).toContain("CHECK_CART");
      const active = await owner.read();
      const turn = active.turns.at(-1)!;
      expect(turn.status).toBe("running");
      expect(turn.tool_summary).toEqual([
        { name: "add_to_cart", phase: "start" },
        expect.objectContaining({ name: "add_to_cart", phase: "end", code: "UNAVAILABLE" }),
      ]);
      expect((await http.post("/api/chat", request, owner.bearer)).status).toBe(409);
      await getDatabase().update(turns).set({ leaseUntil: sql`clock_timestamp() - interval '1 second'` }).where(eq(turns.id, turn.id));
      const resumed = await owner.read();
      expect(resumed.turns.at(-1)).toMatchObject({ status: "interrupted", result: { cart: { items: [{ quantity: 1 }] } } });
      expect(await (await http.post("/api/chat", request, owner.bearer)).text()).toContain("event: done");
      expect((await owner.read()).state.cartVersion).toBe(1);
    } finally { dropAdd = false; }
  });

  it("asks one question in an independent thread and resolves an ambiguous allergen before browsing", async () => {
    const owner = await http.owner();
    for (const text of ["Make it two", "Something nice", "Show me food without nuts", "Add the first option"]) {
      const reply = await owner.send(text);
      expect(reply.last.assistant_text?.match(/\?/g)).toHaveLength(1);
      expect(reply.evidence).toMatchObject({ order_count: 0, turn_usage: { models: [] } });
      expect(reply.state.cartVersion).toBe(0);
    }
    expect((await owner.send("both")).state.hard.avoid).toEqual(["peanut", "tree_nut"]);
  });

  it("retains strict budget and ETA, resolves ordinals and transfers quantity on a milder replacement", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.owner();
    const search = await owner.send("Show spicy vegetarian dosa under 600 within 30 minutes, no peanuts");
    expect(search.last.result?.offers.length).toBeGreaterThan(0);
    const add = await owner.send("I'll take the first one");
    expect(add.last.result?.cart?.items).toHaveLength(1);
    const id = add.state.focus!;
    expect((await owner.send("Please make it two")).last.result?.cart?.items[0].quantity).toBe(2);
    const conflict = await owner.send("Add two more");
    expect(conflict.last.result?.error?.code).toBe("BUDGET_EXCEEDED");
    expect(conflict.state.focus).toBe(id);
    const swap = await owner.send("Replace it with something milder");
    expect(swap.last.result?.cart?.items[0].quantity).toBe(2);
    expect(swap.state.focus).not.toBe(id);
    expect(swap.state.hard).toMatchObject({ diet: "veg", max_total: 599, max_eta: 30, avoid: ["peanut"] });
    expect(swap.evidence.turn_usage.models).toHaveLength(1);
    const remove = await owner.send("Please drop it from my basket");
    expect(remove.last.result?.cart?.items).toEqual([]);
    expect(remove.state.hard).toEqual(swap.state.hard);
  });

  it("serializes browser changes and previews against a running chat edit", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: [] });
    await owner.send("Show dosa options");
    const added = await owner.send("Pick the first option");
    const waiting = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    delay = () => { waiting.resolve(); return release.promise; };
    try {
      const slow = owner.send("Set it to three");
      await waiting.promise;
      const expected_version = added.state.cartVersion;
      expect((await owner.cart("remove", { dish_id: added.state.focus, expected_version })).error?.code).toBe("STALE_CART");
      expect((await owner.cart("preview", { expected_version })).error?.code).toBe("STALE_CART");
      release.resolve();
      expect((await slow).last.result?.cart?.items[0].quantity).toBe(3);
    } finally { release.resolve(); delay = undefined; }
  });

  it("rejects a delayed edit after another tab commits against its base version", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.owner();
    await owner.send("Show dosa options");
    const add = await owner.send("Pick the first option");
    await owner.send("I'm allergic to nuts");
    await owner.send("Cancel");
    const client = await owner.client();
    const waiting = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    delay = () => { waiting.resolve(); return release.promise; };
    try {
      const slow = owner.send("Set it to three");
      await waiting.promise;
      const changed = await client.call("remove_from_cart", { dish_id: add.state.focus!, expected_version: add.state.cartVersion });
      expect(changed.data?.items).toEqual([]);
      release.resolve();
      const result = await slow;
      expect(result.last.result?.error?.code).toMatch(/STALE/);
      expect(result.state.focus).toBeNull();
      expect(result.state.caution?.avoid).toContain("tree_nut");
      expect((await client.call("view_cart", {})).data?.items).toEqual([]);
    } finally { release.resolve(); delay = undefined; await client.close(); }
  });
});
