import { z } from "zod";
import { and, eq, gt, sql } from "drizzle-orm";
import { turns } from "../db/schema";
import { swapLookup } from "../db/repositories/conversations";
import type { Filters, Offer, menuInput, searchInput } from "../contracts/discovery";
import type { Database } from "../db/client";
import { assessBasket, getBasket } from "./cart";
import { cityDishes, menuDish, readOnly, type Transaction } from "./catalogue";
import { CommerceError } from "./error";
import { evaluateOffer, mergeRestrictions, normalizedName } from "./policy";

function page<T>(items: T[], limit: number, offset: number) {
  const result = items.slice(offset, offset + limit);
  return { items: result, next_offset: offset + result.length < items.length ? offset + result.length : null };
}

function queryMatch(offer: Offer, query: string, menu: boolean) {
  const dish = normalizedName(offer.best.name);
  const restaurant = normalizedName(offer.restaurant.name);
  const words = new Set((menu ? dish : `${dish} ${restaurant} ${normalizedName(offer.restaurant.cuisine)}`).split(" "));
  return {
    exact: menu ? dish === query : restaurant === query || dish === query,
    matches: !query || query.split(" ").every((word) => words.has(word)),
  };
}

async function findOffers(tx: Transaction, ownerId: string, filters: Filters, restaurantId?: string, turnId?: string) {
  mergeRestrictions({}, filters);
  const { profile, basket } = await getBasket(tx, ownerId);
  const catalogue = await cityDishes(tx, profile, restaurantId);
  const [turn] = turnId ? await tx.select({ plan: turns.plan }).from(turns).where(and(eq(turns.ownerId, ownerId),
    eq(turns.id, turnId), eq(turns.status, "running"), gt(turns.leaseUntil, sql`clock_timestamp()`))) : [];
  const lookup = swapLookup.safeParse(turn?.plan).data;
  const source = lookup && basket.lines.find((line) => line.dishId === lookup.source);
  if (lookup && (!source || basket.version !== lookup.expectedVersion || restaurantId !== basket.restaurantId)) {
    throw new CommerceError("STALE_CART", "Your cart changed. Choose the item to swap again.");
  }
  const sourceDish = source && catalogue.rows.find((row) => row.id === source.dishId);
  const remaining = source ? { ...basket, lines: basket.lines.filter((line) => line !== source) } : basket;
  const menuRestaurant = restaurantId ? catalogue.restaurants.get(restaurantId)?.restaurant : undefined;
  const query = normalizedName(filters.query ?? "");
  if (filters.query && !query) return { offers: [], restaurant: menuRestaurant };
  const named = !restaurantId && query
    ? [...catalogue.restaurants.values()].find(({ restaurant }) => normalizedName(restaurant.name) === query)?.restaurant.restaurant_id
    : undefined;
  let sameRestaurantFilters: Filters | null;
  try {
    sameRestaurantFilters = mergeRestrictions(basket.hard, filters);
  } catch {
    sameRestaurantFilters = null;
  }
  const current = sameRestaurantFilters && basket.restaurantId && catalogue.restaurants.has(basket.restaurantId)
    ? assessBasket(profile, { ...remaining, hard: sameRestaurantFilters }, catalogue) : null;
  const ranked: { offer: Offer; exact: boolean }[] = [];
  for (const row of catalogue.rows) {
    const match = catalogue.restaurants.get(row.restaurantId);
    if (!match || (named && named !== row.restaurantId)) continue;
    const dish = menuDish(row, match.travel);
    if (!dish) continue;
    if (source && (row.id === source.dishId || (lookup?.lessSpicy && (!sourceDish || dish.spice_level >= sourceDish.spiceLevel)))) continue;
    const same = row.restaurantId === basket.restaurantId;
    const active = same ? sameRestaurantFilters : filters;
    if (!active || !evaluateOffer(profile, active, match.restaurant, dish)) continue;
    if (same && (!current || current.issues.length
      || current.cart.total + dish.price * (source?.quantity ?? 1) > (current.cart.limit_inr ?? Infinity)
      || basket.lines.some((line) => line.dishId === row.id && line.quantity === 50))) continue;
    const offer = { restaurant: match.restaurant, best: dish };
    const found = queryMatch(offer, query, Boolean(restaurantId));
    if (found.matches) ranked.push({ offer, exact: found.exact });
  }
  ranked.sort((left, right) => Number(right.exact) - Number(left.exact)
    || right.offer.best.rating - left.offer.best.rating
    || left.offer.best.eta - right.offer.best.eta
    || left.offer.best.price - right.offer.best.price
    || left.offer.best.dish_id.localeCompare(right.offer.best.dish_id));
  return { offers: ranked.map(({ offer }) => offer), restaurant: menuRestaurant };
}

export function searchRestaurants(db: Database, ownerId: string, input: z.output<typeof searchInput>) {
  return db.transaction(async (tx) => {
    const { offers } = await findOffers(tx, ownerId, input.filters);
    const unique = new Map<string, Offer>();
    for (const offer of offers) {
      if (!unique.has(offer.restaurant.restaurant_id)) unique.set(offer.restaurant.restaurant_id, offer);
    }
    const result = page([...unique.values()], input.limit, input.offset);
    return { matches: result.items, next_offset: result.next_offset };
  }, readOnly);
}

export function getMenu(db: Database, ownerId: string, input: z.output<typeof menuInput>, turnId?: string) {
  return db.transaction(async (tx) => {
    const { offers, restaurant } = await findOffers(tx, ownerId, input.filters, input.restaurant_id, turnId);
    if (!restaurant) throw new CommerceError("NOT_FOUND", "Restaurant is unavailable.");
    const result = page(offers.map((offer) => offer.best), input.limit, input.offset);
    return { restaurant, dishes: result.items, next_offset: result.next_offset };
  }, readOnly);
}
