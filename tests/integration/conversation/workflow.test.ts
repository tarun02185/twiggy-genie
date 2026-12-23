import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDatabase } from "../../../src/db/client";
import { testDatabaseUrl } from "../database";
import { scenarioServer } from "./http";

describe.skipIf(!testDatabaseUrl)("T08 conversational commerce", () => {
  let http: Awaited<ReturnType<typeof scenarioServer>>;
  let delay: (() => Promise<void>) | undefined;
  let seeded = false;
  beforeAll(async () => {
    http = await scenarioServer(async name => { if (name === "update_cart_item") await delay?.(); });
    seeded = Boolean(await getDatabase().query.dishes.findFirst({ where: (d, { eq }) => eq(d.id, "D2114") }));
  });
  afterAll(async () => { await http?.close(); });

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

  it("rejects a delayed edit after another tab commits against its base version", async ({ skip }) => {
    if (!seeded) skip();
    const owner = await http.owner();
    await owner.send("Show dosa options");
    const add = await owner.send("Pick the first option");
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
      expect((await client.call("view_cart", {})).data?.items).toEqual([]);
    } finally { release.resolve(); delay = undefined; await client.close(); }
  });
});
