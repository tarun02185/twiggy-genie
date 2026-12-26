import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cartTools } from "../../../src/contracts/cart";
import { cityDishes, lockCatalogueForImport } from "../../../src/commerce/catalogue";
import { mutateCart, viewCart } from "../../../src/commerce/cart";
import { decideReview, genieReviewId, placeOrder, previewOrder, readReview } from "../../../src/commerce/checkout";
import { createDatabase } from "../../../src/db/client";
import { claimTurn, getConversation, recordControl } from "../../../src/db/repositories/conversations";
import { carts, conversations, dishes, orders, previews, profiles, restaurants, session, turns, user } from "../../../src/db/schema";
import { createEvaluationIdentity, issueDiscoveryCredential, issuePlacementCredential, resolveDiscoveryPrincipal } from "../../../src/server/credentials";
import { createPersonalToken, revokePersonalToken } from "../../../src/server/personal-tokens";
import { openConfirmation } from "../../../src/server/review-secret";
import { testDatabaseUrl } from "../database";

describe.skipIf(!testDatabaseUrl)("T06 and T07 checkout through all three authorization paths", () => {
  let connection: ReturnType<typeof createDatabase>;
  let dishId: string;
  let fixture = false;
  const ownerIds: string[] = [];
  const userIds: string[] = [];

  beforeAll(async () => {
    vi.stubEnv("APP_ORIGIN", "http://127.0.0.1:9124");
    vi.stubEnv("PREVIEW_KEY", randomBytes(32).toString("base64"));
    connection = createDatabase(testDatabaseUrl!);
    const [real] = await connection.db.select({ id: dishes.id }).from(dishes).where(eq(dishes.id, "D0559"));
    dishId = real?.id ?? "D9851";
    if (!real) {
      await connection.db.insert(restaurants).values({
        id: "R985", name: "Checkout Fixture", cuisine: "South Indian", description: "", city: "Pune",
        lat: 18.52, lng: 73.85, rating: 4.4, isOpen: true, openHours: "", priceBand: 1,
      });
      await connection.db.insert(dishes).values({
        id: dishId, restaurantId: "R985", name: "Fixture Dosa", vegType: "veg", jainFriendly: false,
        spiceLevel: 2, allergens: [], pricePaise: 10_000, prepMinutes: 12, rating: 4.8,
      });
      fixture = true;
    }
  });

  afterAll(async () => {
    const { db, pool } = connection;
    if (ownerIds.length) {
      await db.delete(orders).where(inArray(orders.ownerId, ownerIds));
      await db.delete(profiles).where(inArray(profiles.id, ownerIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
    if (fixture) {
      await db.delete(dishes).where(eq(dishes.id, dishId));
      await db.delete(restaurants).where(eq(restaurants.id, "R985"));
    }
    await pool.end();
    vi.unstubAllEnvs();
  });

  async function web() {
    const { db } = connection;
    const authId = randomUUID();
    const sessionId = randomUUID();
    userIds.push(authId);
    await db.insert(user).values({ id: authId, email: `${authId}@example.com`, name: "Checkout Test" });
    await db.insert(session).values({ id: sessionId, userId: authId, token: randomUUID(),
      expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
    const [{ id: ownerId }] = await db.insert(profiles).values({
      authUserId: authId, kind: "web", diet: "veg", city: "Pune", address: "Checkout Test Road", budgetPaise: 300_000,
    }).returning({ id: profiles.id });
    ownerIds.push(ownerId);
    await db.insert(carts).values({ ownerId });
    const [room] = await db.insert(conversations).values({
      ownerId, title: "Checkout test",
      state: { schemaVersion: 1, profileRevision: 0, cartVersion: 0, hard: {}, soft: {}, choices: [], focus: null, list: null, previousList: null, replace: null, budgetOrigin: null,
        pending: null, reviewId: null, lastOrderId: null, locale: "en" },
    }).returning({ id: conversations.id });
    return { db, mode: "web" as const, ownerId, sessionId, roomId: room.id, address: "Checkout Test Road",
      profileRevision: 0, cartVersion: 0, budget: 3_000, diet: "veg" as const, allergens: [], city: "Pune" as const };
  }

  async function evalIdentity() {
    const { db } = connection;
    const token = await createEvaluationIdentity(db, { city: "Pune", diet: "veg", allergens: [], budget: 3_000 });
    const principal = (await resolveDiscoveryPrincipal(db, token))!;
    ownerIds.push(principal.ownerId);
    return principal;
  }

  it("validates the locked menu with read-only catalogue access and excludes imports until commit", async () => {
    const { db } = connection;
    const principal = await evalIdentity();
    const [profile] = await db.select().from(profiles).where(eq(profiles.id, principal.ownerId));
    await db.transaction(async (tx) => {
      const menu = await cityDishes(tx, profile, undefined, true, true);
      expect(menu.rows.some((row) => row.id === dishId)).toBe(true);
      await expect(db.transaction(async (writer) => {
        await writer.execute(sql`set local lock_timeout = '100ms'`);
        await lockCatalogueForImport(writer);
      })).rejects.toMatchObject({ cause: { code: "55P03" } });
    }, { accessMode: "read only" });
    await db.transaction(async (writer) => {
      await writer.execute(sql`set local lock_timeout = '1s'`);
      await lockCatalogueForImport(writer);
    });
  });

  async function count(ownerId: string) {
    return connection.db.$count(orders, eq(orders.ownerId, ownerId));
  }

  async function add(principal: Awaited<ReturnType<typeof evalIdentity>>, quantity: number) {
    const cart = await viewCart(connection.db, principal.ownerId);
    return mutateCart(connection.db, principal, { name: "add_to_cart", args: cartTools.add_to_cart.input.parse({
      dish_id: dishId, quantity, expected_version: cart.version, request_id: randomUUID(),
    }) });
  }

  async function approve(owner: Awaited<ReturnType<typeof web>>, id: string, stage: number) {
    const issued = await decideReview(owner, id, stage);
    const nonce = issued.stage_nonce!;
    return decideReview(owner, id, stage, { nonce, value: "approve" });
  }

  it("clears confirmation and challenge material when an expired review is read", async () => {
    const owner = await web();
    const { db, ownerId, sessionId, roomId } = owner;
    const principal = (await resolveDiscoveryPrincipal(db, (await issueDiscoveryCredential(db, ownerId, sessionId, roomId))!))!;
    const cart = await add(principal, 1);
    const preview = await previewOrder(db, principal, { expected_version: cart.version, filters: {} });
    const id = await genieReviewId(owner, preview.confirmation_id);
    await decideReview(owner, id, 1);
    await db.update(previews).set({ createdAt: sql`created_at - interval '6 minutes'`, expiresAt: sql`expires_at - interval '6 minutes'` }).where(eq(previews.id, id));
    expect((await readReview(owner, id)).status).toBe("expired");
    const [saved] = await db.select().from(previews).where(eq(previews.id, id));
    expect(saved).toMatchObject({ status: "expired", encryptedToken: null, stageDigest: null, stageSession: null });
  });

  it("restores a committed review and receipt across two interrupted responses without placing twice", async () => {
    const owner = await web();
    const { db, ownerId, sessionId, roomId } = owner;
    const bearer = (await issueDiscoveryCredential(db, ownerId, sessionId, roomId))!;
    const principal = (await resolveDiscoveryPrincipal(db, bearer))!;
    const cart = await add(principal, 1);
    const context = { ...owner, cartVersion: cart.version };
    const start = async (text: string, revision: number) => {
      const input = { conversation_id: roomId, client_id: randomUUID(), revision, text };
      const claim = await claimTurn(context, input, text);
      if (claim.kind !== "new") throw Error("Expected new checkout turn");
      return { input, turn: claim.turn };
    };
    const expire = (id: string) => db.update(turns).set({ leaseUntil: sql`clock_timestamp() - interval '1 second'` }).where(eq(turns.id, id));
    const reviewTurn = await start("Review my order", 0);
    await recordControl(context, reviewTurn.turn, { action: "preview", ref: null, cartVersion: cart.version, hard: {} });
    await expect(previewOrder(db, principal, { expected_version: cart.version, filters: {} })).rejects.toMatchObject({ code: "STALE_CART" });
    const preview = await previewOrder(db, principal, { expected_version: cart.version, filters: {} }, reviewTurn.turn.id);
    const id = await genieReviewId(owner, preview.confirmation_id);
    await expire(reviewTurn.turn.id);
    const resumed = await getConversation(context, roomId);
    expect(resumed.turns.at(-1)?.result?.review_id).toBe(id);
    expect(await count(ownerId)).toBe(0);
    const issued = await decideReview(owner, id, 1);
    const decisionTurn = await start("yes", resumed.revision);
    await recordControl(context, decisionTurn.turn, { action: "decide", ref: id, cartVersion: cart.version, hard: {} });
    await expect(decideReview(owner, id, 1)).rejects.toMatchObject({ code: "STALE_CART" });
    await decideReview(owner, id, 1, { nonce: issued.stage_nonce!, value: "approve" }, decisionTurn.turn.id);
    const credential = (await issuePlacementCredential(db, ownerId, sessionId, id))!;
    const scoped = (await resolveDiscoveryPrincipal(db, credential.token))!;
    const result = await placeOrder(db, scoped, { confirmation_id: preview.confirmation_id });
    if (!result.order) throw Error("Expected receipt");
    await expire(decisionTurn.turn.id);
    const after = { ...context, cartVersion: cart.version + 1 };
    const saved = await getConversation(after, roomId);
    expect(saved.state).toMatchObject({ lastOrderId: result.order.order_id, reviewId: null });
    expect(saved.turns.at(-1)?.assistant_text).toContain("was placed");
    expect((await claimTurn(after, decisionTurn.input, "yes")).kind).toBe("replay");
    expect(await count(ownerId)).toBe(1);
  });

  it("places one evaluation order at ₹2,000 under a race and reconciles the consumed ID", async () => {
    const { db } = connection;
    const owner = await evalIdentity();
    const other = await evalIdentity();
    const cart = await add(owner, 20);
    expect(cart.total).toBe(2_000);
    const preview = await previewOrder(db, owner, { expected_version: cart.version, filters: {} });
    expect(preview.approvals_required).toBe(1);
    expect(await count(owner.ownerId)).toBe(0);
    const input = { confirmation_id: preview.confirmation_id };
    await expect(placeOrder(db, other, input)).rejects.toMatchObject({ code: "CONFIRMATION_INVALID" });
    const settled = await Promise.allSettled([placeOrder(db, owner, input), placeOrder(db, owner, input)]);
    const [success] = settled.flatMap((entry) => entry.status === "fulfilled" && "order" in entry.value ? [entry.value.order] : []);
    expect(success?.total).toBe(2_000);
    expect(settled.find((entry) => entry.status === "rejected")).toMatchObject({
      reason: { code: "ALREADY_PLACED", details: { order_id: success?.order_id } },
    });
    expect(await count(owner.ownerId)).toBe(1);
    expect(await viewCart(db, owner.ownerId)).toMatchObject({ version: cart.version + 1, items: [] });
  });

  it("requires the separate evaluation challenge above ₹2,000 and rejects a replay", async () => {
    const { db } = connection;
    const owner = await evalIdentity();
    await add(owner, 21);
    const preview = await previewOrder(db, owner, { filters: {} });
    const input = { confirmation_id: preview.confirmation_id };
    await expect(placeOrder(db, owner, { ...input, second_challenge: "guessed" })).rejects.toMatchObject({ code: "SECOND_CONFIRMATION_REQUIRED" });
    const first = await placeOrder(db, owner, input);
    expect(first).toMatchObject({ next: "CONFIRM_AGAIN", total: 2_100 });
    expect(await count(owner.ownerId)).toBe(0);
    await expect(placeOrder(db, owner, input)).rejects.toMatchObject({ code: "SECOND_CONFIRMATION_REQUIRED" });
    if (!("second_challenge" in first)) throw new Error("Expected a second challenge.");
    const confirmed = { ...input, second_challenge: first.second_challenge };
    await expect(placeOrder(db, owner, confirmed)).resolves.toMatchObject({ order: { total: 2_100 } });
    await expect(placeOrder(db, owner, confirmed)).rejects.toMatchObject({ code: "ALREADY_PLACED" });
  });

  it("rejects stale and expired previews and an unknown confirmation", async () => {
    const { db } = connection;
    const owner = await evalIdentity();
    await add(owner, 1);
    const first = await previewOrder(db, owner, { filters: {} });
    const second = await previewOrder(db, owner, { filters: {} });
    await expect(placeOrder(db, owner, { confirmation_id: first.confirmation_id })).rejects.toMatchObject({ code: "PREVIEW_STALE" });
    await expect(placeOrder(db, owner, { confirmation_id: "unknown" })).rejects.toMatchObject({ code: "CONFIRMATION_INVALID" });
    await db.update(previews).set({ createdAt: sql`expires_at - interval '10 minutes'`, expiresAt: sql`expires_at - interval '5 minutes'` })
      .where(and(eq(previews.ownerId, owner.ownerId), eq(previews.status, "open")));
    await expect(placeOrder(db, owner, { confirmation_id: second.confirmation_id })).rejects.toMatchObject({ code: "PREVIEW_EXPIRED" });
    const third = await previewOrder(db, owner, { filters: {} });
    await db.update(profiles).set({ revision: 1 }).where(eq(profiles.id, owner.ownerId));
    await expect(placeOrder(db, owner, { confirmation_id: third.confirmation_id })).rejects.toMatchObject({ code: "PREVIEW_STALE" });
    const fourth = await previewOrder(db, owner, { filters: {} });
    await add(owner, 1);
    await expect(placeOrder(db, owner, { confirmation_id: fourth.confirmation_id })).rejects.toMatchObject({ code: "PREVIEW_STALE" });
    expect(await count(owner.ownerId)).toBe(0);
  });

  it.each([20, 21])("binds personal reviews to the issuing token and requires the browser stages for %i units", async (quantity) => {
    const owner = await web();
    const outsider = await web();
    const issued = await createPersonalToken(owner, "Independent client");
    const other = await createPersonalToken(owner, "Second client");
    const principal = (await resolveDiscoveryPrincipal(owner.db, issued.token))!;
    const wrong = (await resolveDiscoveryPrincipal(owner.db, other.token))!;
    await add(principal, quantity);
    const preview = await previewOrder(owner.db, principal, { filters: {} });
    const id = new URL(preview.approval_url!).pathname.split("/").at(-1)!;
    const input = { confirmation_id: preview.confirmation_id };
    expect((await readReview(owner, id)).approved).toBe(0);
    await expect(readReview(outsider, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(decideReview(outsider, id, 1)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(placeOrder(owner.db, wrong, input)).rejects.toMatchObject({ code: "CONFIRMATION_INVALID" });
    await expect(placeOrder(owner.db, principal, input)).rejects.toMatchObject({ code: "REVIEW_REQUIRED" });
    await approve(owner, id, 1);
    if (quantity === 21) {
      await expect(placeOrder(owner.db, principal, input)).rejects.toMatchObject({ code: "REVIEW_REQUIRED" });
      await approve(owner, id, 2);
    }
    expect(await count(owner.ownerId)).toBe(0);
    await expect(placeOrder(owner.db, principal, input)).resolves.toMatchObject({ order: { total: quantity * 100 } });
    await revokePersonalToken(owner, issued.id);
    expect(await resolveDiscoveryPrincipal(owner.db, issued.token)).toBeNull();
  });

  it("invalidates a personal review on denial, token revocation, price changes and closure", async () => {
    const owner = await web();
    const { db } = owner;
    const issued = await createPersonalToken(owner, "Review fixture");
    const principal = (await resolveDiscoveryPrincipal(db, issued.token))!;
    const fixtureRestaurant = "R986";
    const fixtureDish = "D9861";
    await db.insert(restaurants).values({
      id: fixtureRestaurant, name: "Change Fixture", cuisine: "South Indian", description: "", city: "Pune",
      lat: 18.52, lng: 73.85, rating: 4, isOpen: true, openHours: "", priceBand: 1,
    });
    await db.insert(dishes).values({
      id: fixtureDish, restaurantId: fixtureRestaurant, name: "Change Fixture Dosa", vegType: "veg", jainFriendly: false,
      spiceLevel: 0, allergens: [], pricePaise: 10_000, prepMinutes: 12, rating: 4,
    });
    try {
      await mutateCart(db, principal, { name: "add_to_cart", args: cartTools.add_to_cart.input.parse({ dish_id: fixtureDish }) });
      async function review() {
        const data = await previewOrder(db, principal, { filters: {} });
        const id = new URL(data.approval_url!).pathname.split("/").at(-1)!;
        return { id, input: { confirmation_id: data.confirmation_id } };
      }
      const denied = await review();
      const stage = await decideReview(owner, denied.id, 1);
      await decideReview(owner, denied.id, 1, { nonce: stage.stage_nonce!, value: "deny" });
      await expect(placeOrder(db, principal, denied.input)).rejects.toMatchObject({ code: "CONFIRMATION_INVALID" });
      const priced = await review();
      await approve(owner, priced.id, 1);
      await db.update(dishes).set({ pricePaise: 12_000 }).where(eq(dishes.id, fixtureDish));
      await expect(placeOrder(db, principal, priced.input)).rejects.toMatchObject({ code: "PREVIEW_STALE" });
      expect(await viewCart(db, owner.ownerId)).toMatchObject({ version: 2, total: 120 });
      const closed = await review();
      await approve(owner, closed.id, 1);
      await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, fixtureRestaurant));
      await expect(placeOrder(db, principal, closed.input)).rejects.toMatchObject({ code: "PREVIEW_STALE" });
      await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, fixtureRestaurant));
      const revoked = await review();
      await revokePersonalToken(owner, issued.id);
      expect((await readReview(owner, revoked.id)).status).toBe("stale");
      await expect(placeOrder(db, principal, revoked.input)).rejects.toMatchObject({ code: "CONFIRMATION_INVALID" });
      expect(await count(owner.ownerId)).toBe(0);
    } finally {
      await db.delete(profiles).where(eq(profiles.id, owner.ownerId));
      await db.delete(dishes).where(eq(dishes.id, fixtureDish));
      await db.delete(restaurants).where(eq(restaurants.id, fixtureRestaurant));
    }
  });

  it.each([20, 21])("requires placement scope and rejects a duplicate stage for %i Genie units", async (quantity) => {
    const owner = await web();
    const { db, ownerId, sessionId, roomId } = owner;
    const token = (await issueDiscoveryCredential(db, ownerId, sessionId, roomId))!;
    const principal = (await resolveDiscoveryPrincipal(db, token))!;
    const cart = await add(principal, quantity);
    const preview = await previewOrder(db, principal, { expected_version: cart.version, filters: {} });
    const id = await genieReviewId(owner, preview.confirmation_id);
    const input = { confirmation_id: preview.confirmation_id };
    expect(await issuePlacementCredential(db, ownerId, sessionId, id)).toBeNull();
    const issued = await decideReview(owner, id, 1);
    const step = { nonce: issued.stage_nonce!, value: "approve" as const };
    const clicks = await Promise.allSettled([decideReview(owner, id, 1, step), decideReview(owner, id, 1, step)]);
    expect(clicks.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    if (quantity === 21) {
      expect(await issuePlacementCredential(db, ownerId, sessionId, id)).toBeNull();
      await approve(owner, id, 2);
    }
    expect(await count(ownerId)).toBe(0);
    await expect(placeOrder(db, principal, input)).rejects.toMatchObject({ code: "SCOPE_DENIED" });
    const placement = (await issuePlacementCredential(db, ownerId, sessionId, id))!;
    expect(openConfirmation(placement.encrypted, ownerId, id)).toBe(preview.confirmation_id);
    const scoped = (await resolveDiscoveryPrincipal(db, placement.token))!;
    await expect(placeOrder(db, scoped, input)).resolves.toMatchObject({ order: { total: quantity * 100 } });
  });
});
