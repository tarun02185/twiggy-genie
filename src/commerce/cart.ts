import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq, inArray, sql } from "drizzle-orm";
import { editPlan } from "../db/repositories/conversations";
import type { CartMutation } from "../contracts/cart";
import { conversationState } from "../contracts/chat";
import { cartSchema, filtersSchema, type Cart, type Dish, type Filters } from "../contracts/discovery";
import type { Database } from "../db/client";
import { cartItems, carts, conversations, dishes, profiles, receipts, turns } from "../db/schema";
import { liveCredential, type McpPrincipal } from "../server/credentials";
import { cityDishes, menuDish, readOnly, type Profile, type Transaction } from "./catalogue";
import { CommerceError } from "./error";
import { limitInr, mergeRestrictions, offerViolation } from "./policy";
import { invalidatePreviews } from "./preview-state";

const restrictions = filtersSchema.omit({ query: true });
type Line = typeof cartItems.$inferSelect;
type Basket = { restaurantId: string | null; version: number; hard: Filters; lines: Line[] };
type Catalogue = Awaited<ReturnType<typeof cityDishes>>;

export async function getBasket(tx: Transaction, ownerId: string, lock = false) {
  const profileQuery = tx.select().from(profiles).where(eq(profiles.id, ownerId));
  const [profile] = await (lock ? profileQuery.for("update") : profileQuery);
  if (!profile) throw new CommerceError("NOT_FOUND", "Profile is unavailable.");
  const cartQuery = tx.select().from(carts).where(eq(carts.ownerId, ownerId));
  const [cart] = await (lock ? cartQuery.for("update") : cartQuery);
  const lines = await tx.select().from(cartItems).where(eq(cartItems.ownerId, ownerId)).orderBy(cartItems.dishId);
  return {
    profile,
    basket: { restaurantId: cart?.restaurantId ?? null, version: cart?.version ?? 0, hard: restrictions.parse(cart?.hard ?? {}), lines },
    capThreadId: cart?.capThreadId ?? null,
  };
}

const explanations: Record<string, string> = {
  CLOSED: "This restaurant is closed.",
  CITY_CONFLICT: "This restaurant is outside the current delivery city.",
  DIET_CONFLICT: "This dish conflicts with the active diet.",
  ALLERGEN_CONFLICT: "This dish declares an allergen you avoid.",
  ETA_EXCEEDED: "The estimated delivery time exceeds your limit.",
  FILTER_CONFLICT: "This dish conflicts with the active filters.",
  METADATA_UNAVAILABLE: "Required dish information is unavailable.",
  BUDGET_EXCEEDED: "A dish exceeds your unit price limit.",
  QUANTITY_LIMIT: "A cart line can have up to 50 units.",
};

export function assessBasket(profile: Profile, basket: Basket, catalogue: Catalogue) {
  const { lines, restaurantId, version, hard } = basket;
  const restaurant = restaurantId ? catalogue.restaurants.get(restaurantId) : undefined;
  const lookup = new Map(catalogue.rows.map((row) => [row.id, row]));
  const issues: CommerceError[] = [];
  const menu: Dish[] = [];
  let eta: number | null = null;
  let priceChanged = false;
  const items = lines.map((line) => {
    const row = lookup.get(line.dishId);
    const dish = row && restaurant ? menuDish(row, restaurant.travel) : null;
    const unitPrice = dish?.price ?? line.pricePaise / 100;
    priceChanged ||= unitPrice * 100 !== line.pricePaise;
    let code: string | null;
    if (!restaurant) code = "CITY_CONFLICT";
    else if (!dish || !row) code = "METADATA_UNAVAILABLE";
    else {
      menu.push(dish);
      eta = Math.max(eta ?? 0, dish.eta);
      const own = restrictions.parse(line.predicates);
      code = offerViolation(profile, hard, restaurant.restaurant, dish)
        ?? offerViolation(profile, own, restaurant.restaurant, dish);
    }
    if (line.quantity > 50) code = "QUANTITY_LIMIT";
    const name = row?.name ?? line.dishId;
    if (code) issues.push(new CommerceError(code, `${name}. ${explanations[code]}`));
    return { dish_id: line.dishId, name, quantity: line.quantity, unit_price: unitPrice, subtotal: unitPrice * line.quantity };
  });
  const total = items.reduce((sum, line) => sum + line.subtotal, 0);
  const limit = limitInr(profile, hard);
  if (limit !== null && total > limit) issues.push(new CommerceError(
    "BUDGET_EXCEEDED", `Your cart costs ₹${total}. Your limit is ₹${limit}.`, false, { total, limit },
  ));
  const cart: Cart = { version, restaurant_id: restaurantId, items, total, eta, limit_inr: limit, blocked: issues.map((issue) => issue.message) };
  return { cart, issues, menu, priceChanged, restaurant: restaurant?.restaurant };
}

export async function inspectBasket(tx: Transaction, profile: Profile, basket: Basket, lock = false) {
  const catalogue = basket.restaurantId
    ? await cityDishes(tx, profile, basket.restaurantId, true, lock) : { restaurants: new Map(), rows: [] };
  return assessBasket(profile, basket, catalogue);
}

export function viewCart(db: Database, ownerId: string, conversationId?: string | null): Promise<Cart> {
  return db.transaction(async (tx) => {
    const { profile, basket } = await getBasket(tx, ownerId);
    const [room] = conversationId ? await tx.select({ state: conversations.state }).from(conversations).where(and(
      eq(conversations.ownerId, ownerId), eq(conversations.id, conversationId),
    )) : [];
    let hard = basket.hard;
    let conflict: string | undefined;
    if (room && basket.lines.length) {
      try {
        hard = mergeRestrictions(hard, conversationState.parse(room.state).hard);
      } catch (error) {
        if (!(error instanceof CommerceError)) throw error;
        conflict = error.message;
      }
    }
    const { cart } = await inspectBasket(tx, profile, { ...basket, hard });
    return conflict ? { ...cart, blocked: [...cart.blocked, conflict] } : cart;
  }, readOnly);
}

function stableInput(value: unknown): unknown {
  if (Array.isArray(value)) return [...new Set(value)].sort();
  if (value && typeof value === "object") return Object.fromEntries(
    Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, stableInput(item)]),
  );
  return value;
}

function firstIssue(issues: CommerceError[]) {
  if (issues[0]) throw issues[0];
}

// Total and unit limits share one provenance marker. Mixed or external limits
// stay protected until the cart is cleared or explicitly replaced.
export function capOwner(before: Filters, incoming: Filters, after: Filters, previous: string | null, room: string | null) {
  const capped = (limits: Filters) => limits.max_total !== undefined || limits.max_price !== undefined;
  if (!capped(after)) return null;
  if (!capped(incoming)) return previous;
  return !capped(before) || previous === room ? room : null;
}

// Call with the owner-scoped conversation row locked. claimTurn takes the
// same lock before inserting a worker. A card cannot overwrite its state.
export async function checkActiveTurn(tx: Transaction, ownerId: string, roomId: string, turnId?: string) {
  const [running] = await tx.select({ id: turns.id }).from(turns).where(and(
    eq(turns.ownerId, ownerId), eq(turns.conversationId, roomId), eq(turns.status, "running"),
  ));
  if (running && running.id !== turnId) throw new CommerceError("STALE_CART", "A message is still processing. Check the conversation before retrying.");
}

export async function mutateCart(db: Database, principal: McpPrincipal, mutation: CartMutation): Promise<Cart> {
  const { ownerId } = principal;
  const { name, args } = mutation;
  if (principal.kind === "genie" && (args.expected_version === undefined || !args.request_id)) {
    throw new CommerceError("INVALID_INPUT", "Genie cart changes require a cart version and request ID.");
  }
  const digest = createHash("sha256").update(JSON.stringify(stableInput(args))).digest();
  const result = await db.transaction(async (tx) => {
    const { profile, basket, capThreadId } = await getBasket(tx, ownerId, true);
    if (!await liveCredential(tx, principal)) throw new CommerceError("UNAUTHENTICATED", "This cart credential is no longer active.");
    const cartScope = eq(carts.ownerId, ownerId);
    if (args.request_id) {
      const [receipt] = await tx.select().from(receipts).where(and(
        eq(receipts.ownerId, ownerId), eq(receipts.requestId, args.request_id),
      ));
      if (receipt) {
        if (receipt.operation !== name || !receipt.inputDigest.equals(digest)) {
          throw new CommerceError("KEY_REUSE", "That request ID was used for a different cart change.");
        }
        return cartSchema.parse(receipt.result);
      }
    }
    if (args.expected_version !== undefined && args.expected_version !== basket.version) {
      throw new CommerceError("STALE_CART", "The cart changed. Review it before trying again.", false, { version: basket.version });
    }

    const conversationId = principal.kind === "genie" ? principal.conversationId : null;
    const roomScope = conversationId ? and(eq(conversations.id, conversationId), eq(conversations.ownerId, ownerId)) : undefined;
    const [room] = roomScope ? await tx.select().from(conversations).where(roomScope).for("update") : [];
    const state = room ? conversationState.parse(room.state) : null;
    if (state?.pending?.kind === "restriction" && name !== "remove_from_cart") {
      throw new CommerceError("CLARIFICATION_REQUIRED", state.pending.question);
    }
    const [worker] = args.request_id ? await tx.select().from(turns).where(and(eq(turns.ownerId, ownerId),
      eq(turns.id, args.request_id))).for("share") : [];
    if (conversationId && !worker) await checkActiveTurn(tx, ownerId, conversationId);
    const plan = editPlan.safeParse(worker?.plan).data;
    if (worker && (worker.status !== "running" || !worker.leaseUntil || worker.leaseUntil.getTime() <= Date.now()
      || plan?.operation !== name || plan.expectedVersion !== args.expected_version || plan.profileRevision !== profile.revision
      || (conversationId && conversationId !== worker.conversationId))) {
      throw new CommerceError("STALE_CART", "This conversation edit has expired.");
    }
    const originalHard = { ...basket.hard };
    const active = { ...state?.hard };
    const line = basket.lines.find((item) => item.dishId === args.dish_id);
    if (name !== "add_to_cart" && !line) throw new CommerceError("LINE_MISSING", "That item is no longer in your cart.");
    if (name === "update_cart_item" && mutation.args.revision_ref) {
      const pending = state?.pending;
      if (principal.kind !== "genie" || pending?.kind !== "revise_limit" || pending.id !== mutation.args.revision_ref
        || pending.sessionId !== principal.sessionId || pending.expiresAt <= Date.now() || pending.version !== basket.version
        || pending.amount !== mutation.args.filters.max_total || line?.quantity !== mutation.args.quantity
        || (basket.hard.max_total !== undefined && capThreadId !== conversationId)
        || pending.amount > (profile.budgetPaise === null ? Infinity : profile.budgetPaise / 100)) {
        throw new CommerceError("FILTER_CONFLICT", "A current, approved budget revision within your profile limit is required.");
      }
      delete active.max_total;
      delete basket.hard.max_total;
    }
    if (plan?.revision && worker) {
      const revision = plan.revision;
      const ceiling = profile.budgetPaise === null ? Infinity : profile.budgetPaise / 100;
      const owned = conversationId !== null && capThreadId === conversationId;
      const filters = name === "remove_from_cart" ? {} : mutation.args.filters;
      for (const key of ["max_total", "max_price"] as const) {
        if (!(key in revision)) continue;
        const wanted = revision[key];
        if (principal.kind !== "genie" || (wanted ?? undefined) !== filters[key]
          || (key === "max_total" && wanted !== null && wanted !== undefined && wanted > ceiling)
          || (basket.hard[key] !== undefined && !owned)) {
          throw new CommerceError("FILTER_CONFLICT", "A current budget revision within your profile limit is required.");
        }
        delete active[key];
        delete basket.hard[key];
      }
    }
    const incoming = name === "remove_from_cart" ? {} : mergeRestrictions(active, mutation.args.filters);
    const targetId = name === "swap_cart_item" ? mutation.args.replacement_id : args.dish_id;
    if (name === "swap_cart_item" && targetId === args.dish_id) {
      throw new CommerceError("FILTER_CONFLICT", "Select a different dish to swap.");
    }
    // Every dish an add brings in, validated together below; one receipt covers them all.
    const requested = name === "add_to_cart"
      ? [{ dish_id: args.dish_id, quantity: mutation.args.quantity }, ...(mutation.args.additional_items ?? [])] : [];
    if (new Set(requested.map((item) => item.dish_id)).size !== requested.length) {
      throw new CommerceError("INVALID_INPUT", "List each dish once in a cart change.");
    }
    const wantedIds = name === "add_to_cart" ? requested.map((item) => item.dish_id) : name === "swap_cart_item" ? [targetId] : [];
    const targetRows = wantedIds.length ? await tx.select().from(dishes).where(inArray(dishes.id, wantedIds)) : [];
    const target = targetRows.find((row) => row.id === targetId);
    const restaurantId = name === "add_to_cart" ? target?.restaurantId : basket.restaurantId;
    if (!restaurantId || targetRows.length !== wantedIds.length) {
      throw new CommerceError("NOT_FOUND", "Dish is unavailable.");
    }
    if (targetRows.some((row) => row.restaurantId !== restaurantId)) {
      throw new CommerceError("FILTER_CONFLICT", name === "swap_cart_item"
        ? "Swaps require a dish from the same restaurant." : "A cart holds dishes from one restaurant. Add dishes from one restaurant at a time.");
    }
    const catalogue = await cityDishes(tx, profile, restaurantId, true, true);
    if (name === "add_to_cart" && !catalogue.restaurants.has(restaurantId)) {
      throw new CommerceError("NOT_FOUND", "Dish is unavailable.");
    }
    // An unresolved allergy blocks bringing in (or adding more of) a dish that declares it.
    const caution = state?.caution;
    const touched = name === "update_cart_item" && line && mutation.args.quantity > line.quantity ? [args.dish_id] : wantedIds;
    const risky = caution && name !== "remove_from_cart"
      ? catalogue.rows.find((row) => touched.includes(row.id) && row.allergens.some((allergen) => caution.avoid.includes(allergen))) : undefined;
    if (risky && caution) {
      const listed = risky.allergens.filter((allergen) => caution.avoid.includes(allergen)).map((allergen) => allergen === "tree_nut" ? "tree nuts" : allergen === "peanut" ? "peanuts" : allergen);
      throw new CommerceError("CLARIFICATION_REQUIRED", `${risky.name} lists ${listed.join(" and ")}. ${caution.question}`);
    }

    const switching = basket.restaurantId !== null && restaurantId !== basket.restaurantId;
    const additions = switching ? [] : basket.lines;
    const candidate = new Map(additions.map((item) => [item.dishId, item]));
    if (name === "remove_from_cart" || name === "swap_cart_item") candidate.delete(args.dish_id);
    if (name === "update_cart_item" && line) candidate.set(line.dishId, { ...line, quantity: mutation.args.quantity });
    if (name === "swap_cart_item" && target) {
      const existing = candidate.get(targetId);
      let predicates = existing?.predicates ?? {};
      const milderList = state?.list?.kind === "replacements" && state.list.request.source === args.dish_id
        && state.replace?.dishId === args.dish_id && state.list.request.lessSpicy;
      if (plan?.lessSpicy || milderList) {
        const original = catalogue.rows.find((row) => row.id === args.dish_id);
        if (!original || target.spiceLevel >= original.spiceLevel) throw new CommerceError("FILTER_CONFLICT", "Choose a milder replacement.");
        predicates = mergeRestrictions(predicates, { max_spice: original.spiceLevel - 1 });
      }
      candidate.set(targetId, {
        ownerId, restaurantId, dishId: targetId, pricePaise: target.pricePaise,
        quantity: (existing?.quantity ?? 0) + line!.quantity, predicates,
      });
    }
    for (const item of requested) {
      const row = targetRows.find((dish) => dish.id === item.dish_id)!;
      const existing = candidate.get(item.dish_id);
      candidate.set(item.dish_id, {
        ownerId, restaurantId, dishId: item.dish_id, pricePaise: row.pricePaise,
        quantity: (existing?.quantity ?? 0) + item.quantity, predicates: existing?.predicates ?? {},
      });
    }
    const lines = [...candidate.values()].sort((a, b) => a.dishId.localeCompare(b.dishId));
    const hard = lines.length ? mergeRestrictions(switching ? {} : basket.hard, incoming) : {};
    const next = { version: basket.version, restaurantId: lines.length ? restaurantId : null, hard, lines };
    const checked = assessBasket(profile, next, catalogue);
    if (name !== "remove_from_cart") firstIssue(checked.issues);
    if (switching && name === "add_to_cart") {
      const sessionId = principal.kind === "genie" ? principal.sessionId : null;
      const pending = state?.pending;
      const now = Date.now();
      const extra = mutation.args.additional_items?.map((item) => ({ dishId: item.dish_id, quantity: item.quantity }));
      if (!mutation.args.replace_cart) {
        if (roomScope && state && sessionId) await tx.update(conversations).set({
          state: { ...state, pending: { kind: "switch", dialog: worker ? undefined : true, dishId: targetId, quantity: mutation.args.quantity,
            version: basket.version, sessionId, expiresAt: now + 120_000, ...(extra && { extra }) } },
        }).where(roomScope);
        return new CommerceError("RESTAURANT_SWITCH", "Replace your current cart with this dish?", false, { version: basket.version });
      }
      if (args.expected_version === undefined || (principal.kind === "genie" && (
        pending?.kind !== "switch" || Boolean(pending.dialog) !== !worker || pending.sessionId !== sessionId || pending.version !== basket.version
        || pending.dishId !== targetId || pending.quantity !== mutation.args.quantity || pending.expiresAt <= now
        || !isDeepStrictEqual(pending.extra ?? [], extra ?? [])
      ))) throw new CommerceError("RESTAURANT_SWITCH", "Review and approve the current cart replacement first.");
    }

    const changed = switching || !isDeepStrictEqual(originalHard, hard) || !isDeepStrictEqual(basket.lines, lines) || checked.priceChanged;
    if (changed) {
      const nextCapOwner = capOwner(switching ? {} : originalHard, incoming, hard, capThreadId, conversationId);
      const prices = new Map(checked.cart.items.map((item) => [item.dish_id, item.unit_price * 100]));
      await tx.delete(cartItems).where(eq(cartItems.ownerId, ownerId));
      await tx.update(carts).set({
        restaurantId: next.restaurantId, hard, capThreadId: nextCapOwner,
        version: ++checked.cart.version, updatedAt: sql`clock_timestamp()`,
      }).where(cartScope);
      await invalidatePreviews(tx, ownerId);
      if (lines.length) await tx.insert(cartItems).values(lines.map((item) => ({
        ...item, pricePaise: prices.get(item.dishId) ?? item.pricePaise,
      })));
      if (roomScope && room && state) await tx.update(conversations).set({
        // Any cart write in this conversation (chat or a card button) makes the cart the latest topic.
        state: { ...state, profileRevision: profile.revision, cartVersion: checked.cart.version, pending: null, topic: "cart",
          focus: target ? targetId : name === "update_cart_item" ? args.dish_id : null, reviewId: null,
          // A completed swap or removal ends replacement mode for that line and retires its replacement list.
          replace: state.replace && name !== "swap_cart_item" && lines.some((item) => item.dishId === state.replace!.dishId) ? state.replace : null,
          list: name === "swap_cart_item" && state.list?.kind === "replacements" ? null : state.list },
        updatedAt: sql`clock_timestamp()`,
      }).where(roomScope);
    }
    if (args.request_id) await tx.insert(receipts).values({
      ownerId, requestId: args.request_id, operation: name, inputDigest: digest, result: checked.cart,
    });
    return checked.cart;
  });
  if (result instanceof CommerceError) throw result;
  return result;
}
