import { sql } from "drizzle-orm";
import { check, foreignKey, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { restaurants } from "./catalogue";
import { conversations } from "./conversations";
import { profiles } from "./identity";

export const carts = pgTable("carts", {
  ownerId: uuid("owner_id").primaryKey().references(() => profiles.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  version: integer().notNull().default(0),
  hard: jsonb().$type<Record<string, unknown>>().notNull().default({}),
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
