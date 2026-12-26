import { asc, getTableColumns, sql, type SQL } from "drizzle-orm";
import { lockCatalogueForImport } from "../../src/commerce/catalogue";
import type { Database } from "../../src/db/client";
import { dishes, restaurants } from "../../src/db/schema";
import { digestCatalogue, type loadCatalogue } from "./input";

function excludedColumns<T extends Record<string, { name: string }>>(columns: T): Record<keyof T, SQL> {
  return Object.fromEntries(Object.entries(columns).map(([key, column]) => [
    key, sql`excluded.${sql.identifier(column.name)}`,
  ])) as Record<keyof T, SQL>;
}

export async function seedCatalogue(db: Database, source: Awaited<ReturnType<typeof loadCatalogue>>) {
  const restaurantRows = source.restaurants.map((row) => ({
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    description: row.description,
    lat: row.lat,
    lng: row.lng,
    rating: row.rating,
    openHours: row.open_hours,
    isOpen: row.is_open,
    priceBand: row.price_band,
  })).sort((left, right) => left.id.localeCompare(right.id));
  const dishRows = source.dishes.map((row) => ({
    id: row.id,
    restaurantId: row.restaurant_id,
    name: row.name,
    vegType: row.veg_type,
    jainFriendly: row.jain_friendly,
    spiceLevel: row.spice_level,
    allergens: [...new Set(row.allergens)].sort(),
    pricePaise: row.price * 100,
    prepMinutes: row.prep_minutes,
    rating: row.rating,
  })).sort((left, right) => left.id.localeCompare(right.id));

  const { id: restaurantId, ...restaurantFields } = getTableColumns(restaurants);
  const { id: dishId, ...dishFields } = getTableColumns(dishes);

  return db.transaction(async (transaction) => {
    await lockCatalogueForImport(transaction);
    await transaction.insert(restaurants).values(restaurantRows).onConflictDoUpdate({
      target: restaurantId,
      set: excludedColumns(restaurantFields),
    });
    await transaction.insert(dishes).values(dishRows).onConflictDoUpdate({
      target: dishId,
      set: excludedColumns(dishFields),
    });
    const savedRestaurants = await transaction.select().from(restaurants).orderBy(asc(restaurantId));
    const savedDishes = await transaction.select().from(dishes).orderBy(asc(dishId));
    const checksum = digestCatalogue(JSON.stringify([savedRestaurants, savedDishes]));
    if (checksum !== digestCatalogue(JSON.stringify([restaurantRows, dishRows]))) {
      throw new Error("Database catalogue differs from the validated import.");
    }
    return { restaurants: savedRestaurants.length, dishes: savedDishes.length, checksum };
  });
}
