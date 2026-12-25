import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq, isNull, sql } from "drizzle-orm";
import { reviewSnapshot, type PlaceInput, type PreviewInput, type Review, type ReviewSnapshot } from "../contracts/checkout";
import { conversationState } from "../contracts/chat";
import type { Database } from "../db/client";
import { cartItems, carts, conversations, credentials, orderItems, orders, previews } from "../db/schema";
import { digestCredential, genieBinding, liveCredential, liveSession, type McpPrincipal } from "../server/credentials";
import { sealConfirmation } from "../server/review-secret";
import type { Transaction } from "./catalogue";
import { checkActiveTurn, capOwner, getBasket, inspectBasket } from "./cart";
import { CommerceError } from "./error";
import { mergeRestrictions } from "./policy";
import { closedPreview, invalidatePreviews } from "./preview-state";

type BasketContext = Awaited<ReturnType<typeof getBasket>>;
type Preview = typeof previews.$inferSelect;
export type ReviewIdentity = { db: Database; ownerId: string; sessionId: string };
const invalid = () => new CommerceError("CONFIRMATION_INVALID", "That confirmation is unavailable.");
const missing = () => new CommerceError("NOT_FOUND", "That review is unavailable.");
const stale = () => new CommerceError("PREVIEW_STALE", "The cart, menu or profile changed. Review the current order again.");
const challenge = () => `tg_stage_${randomBytes(32).toString("base64url")}`;

export async function databaseNow(tx: Transaction): Promise<Date> {
  const result = await tx.execute<{ millis: number }>(
    sql`select floor(extract(epoch from clock_timestamp()) * 1000)::double precision as millis`,
  );
  return new Date(result.rows[0].millis);
}

function binding(principal: McpPrincipal) {
  if (principal.kind !== "genie") return principal.credentialId;
  if (!principal.sessionId || !principal.conversationId) throw invalid();
  return genieBinding(principal.sessionId, principal.conversationId);
}

function snapshot(
  { profile, basket }: BasketContext, checked: Awaited<ReturnType<typeof inspectBasket>>,
): ReviewSnapshot {
  if (checked.issues[0]) throw checked.issues[0];
  if (!checked.restaurant || !checked.cart.eta || !basket.lines.length) throw new CommerceError("EMPTY_CART", "Add a dish before reviewing your order.");
  return reviewSnapshot.parse({
    restaurant: checked.restaurant, cart: checked.cart, menu: checked.menu, hard: basket.hard,
    line_predicates: basket.lines.map((line) => line.predicates),
    destination: { address: profile.address, city: profile.city, lat: profile.lat, lng: profile.lng },
    restrictions: { diet: profile.diet, allergens: profile.allergens },
  });
}

async function refreshPrices(tx: Transaction, ownerId: string, context: BasketContext, checked: Awaited<ReturnType<typeof inspectBasket>>) {
  const current = new Map(checked.cart.items.map((line) => [line.dish_id, line.unit_price * 100]));
  for (const line of context.basket.lines) {
    const pricePaise = current.get(line.dishId);
    if (pricePaise !== undefined && pricePaise !== line.pricePaise) await tx.update(cartItems).set({ pricePaise })
      .where(and(eq(cartItems.ownerId, ownerId), eq(cartItems.dishId, line.dishId)));
  }
  await tx.update(carts).set({ version: context.basket.version + 1, updatedAt: sql`clock_timestamp()` }).where(eq(carts.ownerId, ownerId));
  await invalidatePreviews(tx, ownerId);
}

export async function previewOrder(db: Database, principal: McpPrincipal, input: PreviewInput, turnId?: string) {
  const { ownerId } = principal;
  const reviewBinding = binding(principal);
  const result = await db.transaction(async (tx) => {
    const context = await getBasket(tx, ownerId, true);
    if (!await liveCredential(tx, principal)) throw invalid();
    const { basket } = context;
    if ((principal.kind === "genie" && (principal.scope !== "standard" || input.expected_version === undefined))
      || (input.expected_version !== undefined && input.expected_version !== basket.version)) {
      throw new CommerceError("STALE_CART", "Refresh the current cart before reviewing it.", false, { version: basket.version });
    }
    const roomId = principal.kind === "genie" ? principal.conversationId : null;
    const roomScope = roomId ? and(eq(conversations.ownerId, ownerId), eq(conversations.id, roomId)) : undefined;
    const [room] = roomScope ? await tx.select().from(conversations).where(roomScope).for("update") : [];
    if (roomId) await checkActiveTurn(tx, ownerId, roomId, turnId);
    const state = room ? conversationState.parse(room.state) : null;
    if (state?.pending?.kind === "restriction") throw new CommerceError("CLARIFICATION_REQUIRED", state.pending.question);
    const incoming = mergeRestrictions(state?.hard ?? {}, input.filters);
    const hard = mergeRestrictions(basket.hard, incoming);
    const candidate = { ...basket, hard };
    const checked = await inspectBasket(tx, context.profile, candidate, true);
    // An allergy the customer mentioned but has not resolved must be settled before reviewing a dish that declares it.
    const caution = state?.caution;
    const risky = caution && checked.menu.find((dish) => dish.allergens.some((allergen) => caution.avoid.includes(allergen)));
    if (risky && caution) throw new CommerceError("CLARIFICATION_REQUIRED", `${risky.name} in your cart may conflict with the allergy you mentioned. ${caution.question}`);
    if (checked.priceChanged) {
      await refreshPrices(tx, ownerId, context, checked);
      return stale();
    }
    const frozen = snapshot({ ...context, basket: candidate }, checked);
    if (!isDeepStrictEqual(hard, basket.hard)) {
      const capThreadId = capOwner(basket.hard, incoming, hard, context.capThreadId, roomId);
      await tx.update(carts).set({
        hard, capThreadId, version: ++frozen.cart.version, updatedAt: sql`clock_timestamp()`,
      }).where(eq(carts.ownerId, ownerId));
      await invalidatePreviews(tx, ownerId);
    } else {
      await invalidatePreviews(tx, ownerId, eq(previews.binding, reviewBinding));
    }
    const id = randomUUID();
    const confirmation_id = `tg_confirm_${randomBytes(32).toString("base64url")}`;
    const now = await databaseNow(tx);
    const expiresAt = new Date(now.getTime() + 300_000);
    const required = frozen.cart.total > 2_000 ? 2 : 1;
    await tx.insert(previews).values({
      id, ownerId, tokenDigest: digestCredential(confirmation_id), mode: principal.kind, binding: reviewBinding,
      encryptedToken: principal.kind === "genie" ? sealConfirmation(confirmation_id, ownerId, id) : null,
      conversationId: roomId, profileRevision: context.profile.revision, cartVersion: frozen.cart.version,
      snapshot: frozen, required, createdAt: now, expiresAt,
    });
    if (roomScope && state) await tx.update(conversations).set({
      state: { ...state, cartVersion: frozen.cart.version, profileRevision: context.profile.revision, reviewId: id, pending: null },
    }).where(roomScope);
    return {
      confirmation_id, cart: frozen.cart, expires_at: expiresAt.toISOString(), mode: principal.kind,
      approval_url: principal.kind === "personal" ? new URL(`/review/${id}`, process.env.APP_ORIGIN).href : null,
      approvals_required: required,
    };
  });
  if (result instanceof CommerceError) throw result;
  return result;
}

async function currentPreview(tx: Transaction, context: BasketContext, preview: Preview, now: Date, turnId?: string) {
  if (preview.status === "stale") return stale();
  if (preview.status === "expired") return new CommerceError("PREVIEW_EXPIRED", "This review expired. Review your cart again.");
  if (preview.status !== "open") return invalid();
  let error: CommerceError | undefined;
  if (preview.expiresAt <= now) error = new CommerceError("PREVIEW_EXPIRED", "This review expired. Review your cart again.");
  else if (preview.cartVersion !== context.basket.version || preview.profileRevision !== context.profile.revision) error = stale();
  else {
    const checked = await inspectBasket(tx, context.profile, context.basket, true);
    if (preview.conversationId) {
      const [room] = await tx.select({ state: conversations.state }).from(conversations).where(and(
        eq(conversations.ownerId, preview.ownerId), eq(conversations.id, preview.conversationId),
      )).for("update");
      if (turnId !== undefined) await checkActiveTurn(tx, preview.ownerId, preview.conversationId, turnId);
      const state = room && conversationState.parse(room.state);
      const caution = state?.caution;
      if (!state || state.pending?.kind === "restriction" || state.reviewId !== preview.id
        || (caution && checked.menu.some(dish => dish.allergens.some(a => caution.avoid.includes(a))))
        || !isDeepStrictEqual(mergeRestrictions(context.basket.hard, state.hard), context.basket.hard)) error = stale();
    }
    if (checked.priceChanged) {
      await refreshPrices(tx, preview.ownerId, context, checked);
      return stale();
    }
    if (checked.issues.length || !checked.restaurant || !isDeepStrictEqual(snapshot(context, checked), reviewSnapshot.parse(preview.snapshot))) error = stale();
  }
  if (error) await tx.update(previews).set({
    ...closedPreview, status: error.code === "PREVIEW_EXPIRED" ? "expired" : "stale",
  }).where(and(eq(previews.ownerId, preview.ownerId), eq(previews.id, preview.id)));
  return error;
}

async function orderId(tx: Transaction | Database, preview: Preview) {
  const [order] = await tx.select({ id: orders.id }).from(orders).where(and(
    eq(orders.ownerId, preview.ownerId), eq(orders.previewId, preview.id),
  ));
  return order?.id ?? null;
}

export async function placeOrder(db: Database, principal: McpPrincipal, input: PlaceInput) {
  if (principal.kind === "genie" && principal.scope !== "place") throw new CommerceError("SCOPE_DENIED", "Place orders from the signed-in review.");
  const reviewBinding = binding(principal);
  const result = await db.transaction(async (tx) => {
    const { ownerId } = principal;
    const context = await getBasket(tx, ownerId, true);
    if (!await liveCredential(tx, principal)) throw invalid();
    const [preview] = await tx.select().from(previews).where(and(
      eq(previews.ownerId, ownerId), eq(previews.mode, principal.kind), eq(previews.binding, reviewBinding),
      eq(previews.tokenDigest, digestCredential(input.confirmation_id)),
      principal.kind === "genie" && principal.reviewId ? eq(previews.id, principal.reviewId) : undefined,
    )).for("update");
    if (!preview) throw invalid();
    if (preview.status === "consumed") {
      throw new CommerceError("ALREADY_PLACED", "This review already placed an order.", false, { order_id: await orderId(tx, preview) });
    }
    const now = await databaseNow(tx);
    const error = await currentPreview(tx, context, preview, now);
    if (error) return error;
    const frozen = reviewSnapshot.parse(preview.snapshot);
    const scope = and(eq(previews.ownerId, ownerId), eq(previews.id, preview.id));
    if (principal.kind === "eval" && preview.required === 2) {
      if (preview.approved === 0 && !input.second_challenge) {
        const second_challenge = challenge();
        await tx.update(previews).set({ approved: 1, stageDigest: digestCredential(second_challenge) }).where(scope);
        return { next: "CONFIRM_AGAIN" as const, second_challenge, total: frozen.cart.total, expires_at: preview.expiresAt.toISOString() };
      }
      if (preview.approved !== 1 || !input.second_challenge || !preview.stageDigest
        || !timingSafeEqual(preview.stageDigest, digestCredential(input.second_challenge))) {
        throw new CommerceError("SECOND_CONFIRMATION_REQUIRED", "Use the second challenge from this review after confirming again.");
      }
    } else {
      if (input.second_challenge) throw invalid();
      if (principal.kind !== "eval" && preview.approved !== preview.required) {
        throw new CommerceError("REVIEW_REQUIRED", "Approve this order on the signed-in review page first.");
      }
    }
    const eta = frozen.cart.eta!;
    const [order] = await tx.insert(orders).values({
      ownerId, previewId: preview.id, restaurantId: frozen.restaurant.restaurant_id, restaurantName: frozen.restaurant.name,
      addressSnapshot: frozen.destination, totalPaise: frozen.cart.total * 100, etaMinutes: eta, placedAt: now,
    }).returning({ id: orders.id });
    await tx.insert(orderItems).values(frozen.cart.items.map((line, index) => ({
      ownerId, orderId: order.id, dishId: line.dish_id, name: line.name, unitPaise: line.unit_price * 100,
      quantity: line.quantity, metadata: { menu: frozen.menu[index], predicates: frozen.line_predicates[index],
        hard: frozen.hard, restrictions: frozen.restrictions },
    })));
    await tx.update(previews).set({
      ...closedPreview, approved: preview.required, status: "consumed", consumedAt: now,
    }).where(scope);
    await invalidatePreviews(tx, ownerId);
    await tx.delete(cartItems).where(eq(cartItems.ownerId, ownerId));
    const version = context.basket.version + 1;
    await tx.update(carts).set({ restaurantId: null, version, hard: {}, capThreadId: null, updatedAt: now }).where(eq(carts.ownerId, ownerId));
    if (preview.conversationId) {
      const roomScope = and(eq(conversations.ownerId, ownerId), eq(conversations.id, preview.conversationId));
      const [room] = await tx.select().from(conversations).where(roomScope).for("update");
      if (room) await tx.update(conversations).set({
        state: { ...conversationState.parse(room.state), cartVersion: version, focus: null, pending: null, reviewId: null, lastOrderId: order.id },
        updatedAt: now,
      }).where(roomScope);
    }
    return { order: {
      order_id: order.id, status: "PLACED" as const, total: frozen.cart.total, items: frozen.cart.items,
      placed_at: now.toISOString(), eta, cancellable: true,
    } };
  });
  if (result instanceof CommerceError) throw result;
  return result;
}

function webBinding(identity: ReviewIdentity, preview: Preview) {
  return preview.mode === "personal" || (preview.mode === "genie" && preview.conversationId
    && preview.binding === genieBinding(identity.sessionId, preview.conversationId));
}

async function personalSource(db: Transaction | Database, ownerId: string, id: string) {
  const [token] = await db.select({ label: credentials.label, expiresAt: credentials.expiresAt }).from(credentials)
    .where(and(eq(credentials.ownerId, ownerId), eq(credentials.id, id), eq(credentials.kind, "personal"), isNull(credentials.revokedAt)));
  return token;
}

export async function readReview(identity: ReviewIdentity, id: string): Promise<Review> {
  const [preview] = await identity.db.select().from(previews).where(and(eq(previews.ownerId, identity.ownerId), eq(previews.id, id)));
  if (!preview || preview.mode === "eval" || !webBinding(identity, preview)) throw missing();
  const personal = preview.mode === "personal" ? await personalSource(identity.db, identity.ownerId, preview.binding) : null;
  const now = Date.now();
  const status = preview.status !== "open" ? preview.status : preview.expiresAt.getTime() <= now ? "expired"
    : preview.mode === "personal" && (!personal || personal.expiresAt.getTime() <= now) ? "stale" : "open";
  if (status === "expired" && preview.status === "open") {
    await identity.db.update(previews).set({ ...closedPreview, status: "expired" }).where(and(
      eq(previews.ownerId, identity.ownerId), eq(previews.id, id), eq(previews.status, "open"),
      sql`${previews.expiresAt} <= clock_timestamp()`,
    ));
  }
  return {
    id, snapshot: reviewSnapshot.parse(preview.snapshot), source: preview.mode, label: personal?.label ?? null, status,
    approved: preview.approved, required: preview.required, expires_at: preview.expiresAt.toISOString(),
    order_id: status === "consumed" ? await orderId(identity.db, preview) : null,
  };
}

export async function decideReview(identity: ReviewIdentity, id: string, stage: number, decision?: {
  nonce: string; value: "approve" | "deny";
}, turnId = "") {
  const result = await identity.db.transaction(async (tx) => {
    const context = await getBasket(tx, identity.ownerId, true);
    if (!await liveSession(tx, identity.ownerId, identity.sessionId)) throw missing();
    const scope = and(eq(previews.ownerId, identity.ownerId), eq(previews.id, id));
    const [review] = await tx.select().from(previews).where(scope).for("update");
    if (!review || !webBinding(identity, review)) throw missing();
    const now = await databaseNow(tx);
    if (review.mode === "personal") {
      const token = await personalSource(tx, identity.ownerId, review.binding);
      if (!token || token.expiresAt <= now) return stale();
    }
    const error = await currentPreview(tx, context, review, now, turnId);
    if (error) return error;
    if (review.approved >= review.required || stage !== review.approved + 1) {
      throw new CommerceError("STAGE_INVALID", "That approval stage is no longer active.");
    }
    if (!decision) {
      const stage_nonce = challenge();
      await tx.update(previews).set({ stageDigest: digestCredential(stage_nonce), stageSession: identity.sessionId }).where(scope);
      return { stage_nonce, status: review.status, approved: review.approved, required: review.required, source: review.mode };
    }
    if (review.stageSession !== identity.sessionId || !review.stageDigest
      || !timingSafeEqual(review.stageDigest, digestCredential(decision.nonce))) {
      throw new CommerceError("STAGE_INVALID", "That approval is no longer current. Review the order again.");
    }
    const denied = decision.value === "deny";
    const approved = denied ? review.approved : review.approved + 1;
    const status = denied ? "denied" : "open";
    await tx.update(previews).set({ status, approved, stageDigest: null, stageSession: null,
      ...(denied && { encryptedToken: null }),
    }).where(scope);
    return { status, approved, required: review.required, source: review.mode };
  });
  if (result instanceof CommerceError) throw result;
  return result;
}

export async function genieReviewId(identity: ReviewIdentity, confirmation: string) {
  const [row] = await identity.db.select().from(previews).where(and(
    eq(previews.ownerId, identity.ownerId), eq(previews.mode, "genie"), eq(previews.tokenDigest, digestCredential(confirmation)),
  ));
  if (!row || !webBinding(identity, row)) throw missing();
  return row.id;
}
