import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createDatabase } from "../../../src/db/client";
import { claimTurn, finishTurn, getConversation, newConversation, recordEdit } from "../../../src/db/repositories/conversations";
import { profiles, turns } from "../../../src/db/schema";
import { mutateCart } from "../../../src/commerce/cart";
import { createEvaluationIdentity, resolveDiscoveryPrincipal } from "../../../src/server/credentials";
import { testDatabaseUrl } from "../database";

describe.skipIf(!testDatabaseUrl)("durable conversation recovery", () => {
  it("recovers a committed edit by receipt after the worker disappears, and fences its late reply", async ({ skip }) => {
    const { db, pool } = createDatabase(testDatabaseUrl!);
    let ownerId: string | undefined;
    try {
      if (!(await db.query.dishes.findFirst({ where: (dish, { eq }) => eq(dish.id, "D2114") }))) skip();
      const bearer = await createEvaluationIdentity(db, { diet: "veg", allergens: [], city: "Bengaluru" });
      const principal = (await resolveDiscoveryPrincipal(db, bearer))!;
      ownerId = principal.ownerId;
      const context = { db, mode: "eval" as const, bearer, ownerId, profileRevision: 0, cartVersion: 0, address: null, budget: null, budgetPaise: null, diet: "veg" as const, allergens: [], city: "Bengaluru" as const };
      const room = await newConversation(context);
      const input = { conversation_id: room.id, client_id: randomUUID(), revision: 0, text: "Add the first option" };
      const claim = await claimTurn(context, input, input.text);
      if (claim.kind !== "new") throw Error("Expected a new turn");
      const hard = { max_total: 550 };
      const plan = { operation: "add_to_cart" as const, requestId: claim.turn.id, expectedVersion: 0, focus: "D2114", hard };
      await recordEdit(context, claim.turn, plan);
      const cart = await mutateCart(db, principal, { name: "add_to_cart", args: {
        dish_id: "D2114", filters: hard, quantity: 1, replace_cart: false, expected_version: 0, request_id: plan.requestId,
      } });
      expect((await claimTurn(context, input, input.text)).kind).toBe("error");
      await db.update(turns).set({ leaseUntil: sql`clock_timestamp() - interval '1 second'` }).where(eq(turns.id, claim.turn.id));
      const resumed = await getConversation({ ...context, cartVersion: cart.version }, room.id);
      expect(resumed).toMatchObject({ revision: 1, state: { focus: "D2114", hard }, turns: [{ status: "interrupted", result: { cart } }] });
      expect((await claimTurn(context, input, input.text)).kind).toBe("replay");
      expect(await finishTurn(context, claim.turn, { status: "complete", assistantText: "late", state: claim.state,
        output: { cart: null, offers: [], error: null }, tools: [], usage: { models: [] } })).toBeNull();
    } finally {
      if (ownerId) await db.delete(profiles).where(eq(profiles.id, ownerId));
      await pool.end();
    }
  });
});
