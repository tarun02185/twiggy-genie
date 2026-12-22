import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, numeric, pgTable, smallint, text, unique } from "drizzle-orm/pg-core";
import type { Allergen, City } from "../../contracts/identity";

export const restaurants = pgTable("restaurants", {
  id: text().primaryKey(),
  name: text().notNull(),
  city: text().$type<City>().notNull(),
  cuisine: text().notNull(),
  description: text().notNull(),
  lat: numeric({ precision: 9, scale: 6, mode: "number" }).notNull(),
  lng: numeric({ precision: 9, scale: 6, mode: "number" }).notNull(),
  rating: numeric({ precision: 2, scale: 1, mode: "number" }).notNull(),
  openHours: text("open_hours").notNull(),
  isOpen: boolean("is_open").notNull(),
  priceBand: smallint("price_band").notNull(),
}, (table) => [
  index("restaurants_city_open_cuisine_rating_idx").on(table.city, table.isOpen, table.cuisine, table.rating.desc()),
  check("restaurants_id_check", sql`${table.id} ~ '^R[0-9]{3}$'`),
  check("restaurants_city_check", sql`${table.city} IN ('Bengaluru','Chennai','Delhi','Hyderabad','Mumbai','Pune')`),
  check("restaurants_coordinates_check", sql`${table.lat} BETWEEN -90 AND 90 AND ${table.lng} BETWEEN -180 AND 180`),
  check("restaurants_rating_check", sql`${table.rating} BETWEEN 0 AND 5`),
  check("restaurants_price_band_check", sql`${table.priceBand} BETWEEN 1 AND 4`),
]);

export const dishes = pgTable("dishes", {
  id: text().primaryKey(),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  name: text().notNull(),
  vegType: text("veg_type").$type<"veg" | "egg" | "nonveg">().notNull(),
  jainFriendly: boolean("jain_friendly").notNull(),
  spiceLevel: smallint("spice_level").notNull(),
  allergens: text().array().$type<Allergen[]>().notNull(),
  pricePaise: bigint("price_paise", { mode: "number" }).notNull(),
  prepMinutes: smallint("prep_minutes").notNull(),
  rating: numeric({ precision: 2, scale: 1, mode: "number" }).notNull(),
}, (table) => [
  unique("dishes_restaurant_id_id_unique").on(table.restaurantId, table.id),
  index("dishes_restaurant_price_idx").on(table.restaurantId, table.pricePaise),
  check("dishes_id_check", sql`${table.id} ~ '^D[0-9]{4}$'`),
  check("dishes_type_check", sql`${table.vegType} IN ('veg','egg','nonveg') AND (NOT ${table.jainFriendly} OR ${table.vegType} = 'veg')`),
  check("dishes_spice_check", sql`${table.spiceLevel} BETWEEN 0 AND 5`),
  check("dishes_allergens_check", sql`array_position(${table.allergens}, NULL) IS NULL AND ${table.allergens} <@ ARRAY['peanut','tree_nut','dairy','egg','gluten','soy','shellfish']::text[]`),
  check("dishes_price_check", sql`${table.pricePaise} > 0 AND ${table.pricePaise} % 100 = 0`),
  check("dishes_prep_check", sql`${table.prepMinutes} BETWEEN 1 AND 240`),
  check("dishes_rating_check", sql`${table.rating} BETWEEN 0 AND 5`),
]);
