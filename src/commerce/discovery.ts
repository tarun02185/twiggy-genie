import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { dishSchema, type Cart, type Filters, type Offer, type Restaurant, type menuInput, type searchInput } from "../contracts/discovery";
import type { Database } from "../db/client";
import { carts, dishes, profiles, restaurants } from "../db/schema";
import { evaluateOffer, normalizedName, travelMinutes } from "./policy";

export class ReadToolError extends Error {
  constructor(readonly code: string, message: string, readonly retryable = false) {
    super(message);
  }
}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function profileAndCart(tx: Transaction, ownerId: string) {
  const [row] = await tx.select({
    city: profiles.city, lat: profiles.lat, lng: profiles.lng, diet: profiles.diet,
    allergens: profiles.allergens, budgetPaise: profiles.budgetPaise,
    version: carts.version, restaurantId: carts.restaurantId,
  }).from(profiles).leftJoin(carts, eq(carts.ownerId, profiles.id)).where(eq(profiles.id, ownerId));
  if (!row) throw new ReadToolError("NOT_FOUND", "Profile is unavailable.");
  if (row.restaurantId !== null) throw new ReadToolError("UNAVAILABLE", "This cart cannot be read at the moment.", true);
  return row;
}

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

async function findOffers(tx: Transaction, ownerId: string, filters: Filters, restaurantId?: string) {
  if ((filters.min_spice ?? 0) > (filters.max_spice ?? 5)) {
    throw new ReadToolError("FILTER_CONFLICT", "The minimum spice level exceeds the maximum.");
  }
  const profile = await profileAndCart(tx, ownerId);
  const shops = await tx.select({
    restaurant_id: restaurants.id, name: restaurants.name, city: restaurants.city, cuisine: restaurants.cuisine,
    rating: restaurants.rating, is_open: restaurants.isOpen, price_band: restaurants.priceBand,
    lat: restaurants.lat, lng: restaurants.lng,
  }).from(restaurants).where(eq(restaurants.city, profile.city));
  const scoped = restaurantId ? shops.filter((shop) => shop.restaurant_id === restaurantId) : shops;
  if (restaurantId && scoped.length === 0) throw new ReadToolError("NOT_FOUND", "Restaurant is unavailable.");
  if (scoped.length === 0) return { offers: [], restaurant: undefined };

  const centre = {
    lat: shops.reduce((sum, shop) => sum + shop.lat, 0) / shops.length,
    lng: shops.reduce((sum, shop) => sum + shop.lng, 0) / shops.length,
  };
  const origin = profile.lat === null || profile.lng === null ? centre : { lat: profile.lat, lng: profile.lng };
  const candidates = new Map<string, { restaurant: Restaurant; minutes: number }>();
  let menuRestaurant: Restaurant | undefined;
  for (const { lat, lng, ...restaurant } of scoped) {
    if (restaurant.restaurant_id === restaurantId) menuRestaurant = restaurant;
    if (restaurant.is_open) candidates.set(restaurant.restaurant_id, { restaurant, minutes: travelMinutes(origin, { lat, lng }) });
  }
  if (!candidates.size) return { offers: [], restaurant: menuRestaurant };

  const rows = await tx.select().from(dishes).where(inArray(dishes.restaurantId, [...candidates.keys()]));
  const query = normalizedName(filters.query ?? "");
  if (filters.query && !query) return { offers: [], restaurant: menuRestaurant };
  const ranked: { offer: Offer; exact: boolean }[] = [];
  for (const row of rows) {
    const match = candidates.get(row.restaurantId);
    if (!match || row.pricePaise <= 0 || row.pricePaise % 100 !== 0 || (row.jainFriendly && row.vegType !== "veg")) continue;
    const dish = dishSchema.safeParse({
      dish_id: row.id, name: row.name, veg_type: row.vegType, jain_friendly: row.jainFriendly,
      spice_level: row.spiceLevel, allergens: row.allergens, price: row.pricePaise / 100,
      prep_minutes: row.prepMinutes, rating: row.rating, eta: row.prepMinutes + match.minutes,
    });
    if (!dish.success || !evaluateOffer(profile, filters, match.restaurant, dish.data)) continue;
    const offer = { restaurant: match.restaurant, best: dish.data };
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

const readOnly = { accessMode: "read only", isolationLevel: "repeatable read" } as const;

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

export function getMenu(db: Database, ownerId: string, input: z.output<typeof menuInput>) {
  return db.transaction(async (tx) => {
    const { offers, restaurant } = await findOffers(tx, ownerId, input.filters, input.restaurant_id);
    if (!restaurant) throw new ReadToolError("NOT_FOUND", "Restaurant is unavailable.");
    const result = page(offers.map((offer) => offer.best), input.limit, input.offset);
    return { restaurant, dishes: result.items, next_offset: result.next_offset };
  }, readOnly);
}

export function viewCart(db: Database, ownerId: string): Promise<Cart> {
  return db.transaction(async (tx) => {
    const row = await profileAndCart(tx, ownerId);
    return {
      version: row.version ?? 0, restaurant_id: null, items: [], total: 0, eta: null,
      limit_inr: row.budgetPaise === null ? null : row.budgetPaise / 100, blocked: [],
    };
  }, readOnly);
}
