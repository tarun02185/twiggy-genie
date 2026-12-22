import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { z } from "zod";
import type { approvalMode, ReviewSnapshot, reviewStatus } from "../../contracts/checkout";
import { bytea } from "./bytes";
import { dishes, restaurants } from "./catalogue";
import { conversations } from "./conversations";
import { profiles } from "./identity";

const utc = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });

export const previews = pgTable("previews", {
  id: uuid().primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
  tokenDigest: bytea("token_digest").notNull().unique(),
  encryptedToken: bytea("encrypted_token"),
  mode: text().$type<z.output<typeof approvalMode>>().notNull(),
  binding: text().notNull(),
  conversationId: uuid("conversation_id"),
  cartVersion: integer("cart_version").notNull(),
  profileRevision: integer("profile_revision").notNull(),
  snapshot: jsonb().$type<ReviewSnapshot>().notNull(),
  required: smallint().$type<1 | 2>().notNull(),
  approved: smallint().notNull().default(0),
  stageDigest: bytea("stage_digest"),
  stageSession: text("stage_session"),
  status: text().$type<z.output<typeof reviewStatus>>().notNull().default("open"),
  createdAt: utc("created_at").notNull(),
  expiresAt: utc("expires_at").notNull(),
  consumedAt: utc("consumed_at"),
}, (table) => [
  unique("previews_owner_id_id_unique").on(table.ownerId, table.id),
  uniqueIndex("previews_open_binding_unique").on(table.ownerId, table.binding).where(sql`${table.status} = 'open'`),
  index("previews_owner_status_idx").on(table.ownerId, table.status),
  index("previews_expires_at_idx").on(table.expiresAt),
  foreignKey({ name: "previews_owner_conversation_fk", columns: [table.ownerId, table.conversationId],
    foreignColumns: [conversations.ownerId, conversations.id] }).onDelete("cascade"),
  check("previews_mode_check", sql`(${table.mode} = 'genie' AND ${table.conversationId} IS NOT NULL)
    OR (${table.mode} IN ('eval', 'personal') AND ${table.conversationId} IS NULL)`),
  check("previews_status_check", sql`${table.status} IN ('open', 'denied', 'stale', 'expired', 'consumed')
    AND (${table.status} = 'consumed') = (${table.consumedAt} IS NOT NULL)`),
  check("previews_approvals_check", sql`${table.required} IN (1, 2) AND ${table.approved} BETWEEN 0 AND ${table.required}`),
  check("previews_expiry_check", sql`${table.expiresAt} = ${table.createdAt} + interval '5 minutes'`),
  check("previews_digest_check", sql`octet_length(${table.tokenDigest}) = 32 AND octet_length(${table.stageDigest}) = 32`),
  check("previews_snapshot_check", sql`jsonb_typeof(${table.snapshot}) = 'object' AND ${table.profileRevision} >= 0 AND ${table.cartVersion} >= 0`),
]);

export const orders = pgTable("orders", {
  id: uuid().primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
  previewId: uuid("preview_id").notNull().unique(),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  restaurantName: text("restaurant_name").notNull(),
  addressSnapshot: jsonb("address_snapshot").$type<ReviewSnapshot["destination"]>().notNull(),
  totalPaise: bigint("total_paise", { mode: "number" }).notNull(),
  etaMinutes: integer("eta_minutes").notNull(),
  placedAt: utc("placed_at").notNull(),
  cancelledAt: utc("cancelled_at"),
}, (table) => [
  unique("orders_owner_id_id_unique").on(table.ownerId, table.id),
  index("orders_owner_placed_idx").on(table.ownerId, table.placedAt.desc(), table.id.desc()),
  foreignKey({ name: "orders_owner_preview_fk", columns: [table.ownerId, table.previewId],
    foreignColumns: [previews.ownerId, previews.id] }),
  check("orders_amount_check", sql`${table.totalPaise} > 0 AND ${table.totalPaise} % 100 = 0 AND ${table.etaMinutes} > 0`),
  check("orders_cancellation_check", sql`${table.cancelledAt} >= ${table.placedAt}`),
]);

export const orderItems = pgTable("order_items", {
  ownerId: uuid("owner_id").notNull(),
  orderId: uuid("order_id").notNull(),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  name: text().notNull(),
  unitPaise: bigint("unit_paise", { mode: "number" }).notNull(),
  quantity: smallint().notNull(),
  metadata: jsonb().notNull(),
}, (table) => [
  primaryKey({ columns: [table.orderId, table.dishId] }),
  foreignKey({ name: "order_items_owner_order_fk", columns: [table.ownerId, table.orderId],
    foreignColumns: [orders.ownerId, orders.id] }).onDelete("cascade"),
  check("order_items_amount_check", sql`${table.quantity} BETWEEN 1 AND 50 AND ${table.unitPaise} > 0 AND ${table.unitPaise} % 100 = 0`),
]);
