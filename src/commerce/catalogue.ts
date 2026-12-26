import { eq, inArray, sql } from "drizzle-orm";
import { dishSchema, type Restaurant } from "../contracts/discovery";
import type { Database } from "../db/client";
import { dishes, profiles, restaurants } from "../db/schema";
import { travelMinutes } from "./policy";

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type Profile = typeof profiles.$inferSelect;
export const readOnly = { accessMode: "read only", isolationLevel: "repeatable read" } as const;

// Runtime has SELECT only on the menu. Coordinate with the sole catalogue
// writer across both tables, including new shops that affect the city centroid.
const catalogueKey = sql`hashtext('twiggy.catalogue')`;
export async function lockCatalogueForImport(tx: Transaction) {
  await tx.execute(sql`select pg_advisory_xact_lock(${catalogueKey})`);
}

export async function cityRestaurants(tx: Transaction, city: Profile["city"]) {
  return tx.select({
    restaurant_id: restaurants.id, name: restaurants.name, city: restaurants.city, cuisine: restaurants.cuisine,
    rating: restaurants.rating, is_open: restaurants.isOpen, price_band: restaurants.priceBand,
    lat: restaurants.lat, lng: restaurants.lng,
  }).from(restaurants).where(eq(restaurants.city, city)).orderBy(restaurants.id);
}

export function cityOrigin(profile: Profile, shops: Awaited<ReturnType<typeof cityRestaurants>>) {
  if (profile.lat !== null && profile.lng !== null) return { lat: profile.lat, lng: profile.lng };
  return {
    lat: shops.reduce((sum, shop) => sum + shop.lat, 0) / shops.length,
    lng: shops.reduce((sum, shop) => sum + shop.lng, 0) / shops.length,
  };
}

export async function cityDishes(tx: Transaction, profile: Profile, restaurantId?: string, includeClosed = false, lock = false) {
  if (lock) await tx.execute(sql`select pg_advisory_xact_lock_shared(${catalogueKey})`);
  const shops = await cityRestaurants(tx, profile.city);
  const origin = cityOrigin(profile, shops);
  const restaurants = new Map<string, { restaurant: Restaurant; travel: number }>();
  for (const { lat, lng, ...restaurant } of shops) {
    if (!restaurantId || restaurant.restaurant_id === restaurantId) {
      restaurants.set(restaurant.restaurant_id, { restaurant, travel: travelMinutes(origin, { lat, lng }) });
    }
  }
  const ids = [...restaurants].filter(([, row]) => includeClosed || row.restaurant.is_open).map(([id]) => id);
  const query = tx.select().from(dishes).where(inArray(dishes.restaurantId, ids));
  const rows = ids.length ? await (lock ? query.orderBy(dishes.id) : query) : [];
  return { restaurants, rows };
}

export function menuDish(row: typeof dishes.$inferSelect, travel: number) {
  if (row.pricePaise <= 0 || row.pricePaise % 100 !== 0 || (row.jainFriendly && row.vegType !== "veg")) return null;
  const dish = dishSchema.safeParse({
    dish_id: row.id, name: row.name, veg_type: row.vegType, jain_friendly: row.jainFriendly,
    spice_level: row.spiceLevel, allergens: row.allergens, price: row.pricePaise / 100,
    prep_minutes: row.prepMinutes, rating: row.rating, eta: row.prepMinutes + travel,
  });
  return dish.data ?? null;
}
