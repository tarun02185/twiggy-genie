import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import type { Cart, Filters } from "../../contracts/discovery";
import { bytea } from "./bytes";
import { dishes, restaurants } from "./catalogue";
import { conversations } from "./conversations";
import { profiles } from "./identity";

export const carts = pgTable("carts", {
  ownerId: uuid("owner_id").primaryKey().references(() => profiles.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  version: integer().notNull().default(0),
  hard: jsonb().$type<Filters>().notNull().default({}),
  capThreadId: uuid("cap_thread_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  foreignKey({
    name: "carts_owner_cap_thread_fk", columns: [table.ownerId, table.capThreadId],
    foreignColumns: [conversations.ownerId, conversations.id],
  }),
  unique("carts_owner_restaurant_unique").on(table.ownerId, table.restaurantId),
  check("carts_version_check", sql`${table.version} >= 0`),
  check("carts_hard_check", sql`jsonb_typeof(${table.hard}) = 'object'`),
  check("carts_empty_state_check", sql`${table.restaurantId} IS NOT NULL OR (${table.capThreadId} IS NULL AND ${table.hard} = '{}'::jsonb)`),
]);

export const cartItems = pgTable("cart_items", {
  ownerId: uuid("owner_id").notNull(),
  restaurantId: text("restaurant_id").notNull(),
  dishId: text("dish_id").notNull(),
  quantity: smallint().notNull(),
  pricePaise: bigint("price_paise", { mode: "number" }).notNull(),
  predicates: jsonb().$type<Filters>().notNull().default({}),
}, (table) => [
  primaryKey({ columns: [table.ownerId, table.dishId] }),
  foreignKey({ name: "cart_items_cart_fk", columns: [table.ownerId, table.restaurantId],
    foreignColumns: [carts.ownerId, carts.restaurantId] }).onDelete("cascade"),
  foreignKey({ name: "cart_items_dish_fk", columns: [table.restaurantId, table.dishId],
    foreignColumns: [dishes.restaurantId, dishes.id] }),
  check("cart_items_quantity_check", sql`${table.quantity} BETWEEN 1 AND 50`),
  check("cart_items_price_check", sql`${table.pricePaise} > 0 AND ${table.pricePaise} % 100 = 0`),
  check("cart_items_predicates_check", sql`jsonb_typeof(${table.predicates}) = 'object'`),
]);

export const receipts = pgTable("receipts", {
  ownerId: uuid("owner_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
  requestId: uuid("request_id").notNull(),
  operation: text().notNull(),
  inputDigest: bytea("input_digest").notNull(),
  result: jsonb().$type<Cart>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.ownerId, table.requestId] }),
  index("receipts_created_at_idx").on(table.createdAt),
  check("receipts_digest_check", sql`octet_length(${table.inputDigest}) = 32`),
]);
