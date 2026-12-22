import { sql } from "drizzle-orm";
import {
  bigint, check, foreignKey, index, integer, numeric, pgTable, primaryKey, text, timestamp, uuid,
} from "drizzle-orm/pg-core";
import type { Allergen, City, Diet } from "../../contracts/identity";
import { session, user } from "./auth";
import { bytea } from "./bytes";
import { previews } from "./checkout";
import { conversations } from "./conversations";

const utc = (name: string) => timestamp(name, { withTimezone: true });

export const profiles = pgTable("profiles", {
  id: uuid().primaryKey().defaultRandom(),
  authUserId: text("auth_user_id").unique().references(() => user.id, { onDelete: "cascade" }),
  kind: text().$type<"web" | "eval">().notNull(),
  city: text().$type<City>().notNull(),
  address: text(),
  lat: numeric({ precision: 9, scale: 6, mode: "number" }),
  lng: numeric({ precision: 9, scale: 6, mode: "number" }),
  diet: text().$type<Diet>().notNull(),
  allergens: text().array().$type<Allergen[]>().notNull().default(sql`'{}'::text[]`),
  budgetPaise: bigint("budget_paise", { mode: "number" }),
  revision: integer().notNull().default(0),
  createdAt: utc("created_at").notNull().defaultNow(),
  updatedAt: utc("updated_at").notNull().defaultNow(),
}, (table) => [
  check("profiles_kind_check", sql`(${table.kind} = 'web' AND ${table.authUserId} IS NOT NULL AND ${table.address} IS NOT NULL AND char_length(btrim(${table.address})) BETWEEN 1 AND 240) OR (${table.kind} = 'eval' AND ${table.authUserId} IS NULL AND ${table.address} IS NULL)`),
  check("profiles_city_check", sql`${table.city} IN ('Bengaluru','Chennai','Delhi','Hyderabad','Mumbai','Pune')`),
  check("profiles_coordinates_check", sql`(${table.lat} IS NULL AND ${table.lng} IS NULL) OR (${table.lat} IS NOT NULL AND ${table.lng} IS NOT NULL AND ${table.lat} BETWEEN -90 AND 90 AND ${table.lng} BETWEEN -180 AND 180)`),
  check("profiles_diet_check", sql`${table.diet} IN ('veg','jain','eggetarian','nonveg')`),
  check("profiles_allergens_check", sql`array_position(${table.allergens}, NULL) IS NULL AND ${table.allergens} <@ ARRAY['peanut','tree_nut','dairy','egg','gluten','soy','shellfish']::text[]`),
  check("profiles_budget_check", sql`${table.budgetPaise} BETWEEN 0 AND 1000000000 AND ${table.budgetPaise} % 100 = 0`),
  check("profiles_revision_check", sql`${table.revision} >= 0`),
]);

export const credentials = pgTable("credentials", {
  id: uuid().primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
  kind: text().$type<"genie" | "personal" | "eval">().notNull(),
  digest: bytea().notNull().unique(),
  label: text(),
  sessionId: text("session_id").references(() => session.id, { onDelete: "cascade" }),
  conversationId: uuid("conversation_id"),
  scope: text().$type<"standard" | "place" | "personal" | "eval">().notNull(),
  reviewId: uuid("review_id"),
  createdAt: utc("created_at").notNull().defaultNow(),
  expiresAt: utc("expires_at").notNull(),
  revokedAt: utc("revoked_at"),
}, (table) => [
  index("credentials_owner_kind_idx").on(table.ownerId, table.kind),
  index("credentials_expires_at_idx").on(table.expiresAt),
  foreignKey({
    name: "credentials_owner_review_fk", columns: [table.ownerId, table.reviewId],
    foreignColumns: [previews.ownerId, previews.id],
  }).onDelete("cascade"),
  foreignKey({
    name: "credentials_owner_conversation_fk", columns: [table.ownerId, table.conversationId],
    foreignColumns: [conversations.ownerId, conversations.id],
  }).onDelete("cascade"),
  check("credentials_scope_check", sql`(
    (${table.kind} = 'genie' AND ${table.sessionId} IS NOT NULL AND
      ((${table.scope} = 'standard' AND ${table.reviewId} IS NULL) OR
       (${table.scope} = 'place' AND ${table.reviewId} IS NOT NULL AND ${table.conversationId} IS NOT NULL))) OR
    ((${table.kind}, ${table.scope}) IN (('personal','personal'),('eval','eval')) AND
      ${table.sessionId} IS NULL AND ${table.conversationId} IS NULL AND ${table.reviewId} IS NULL)
  )`),
  check("credentials_label_check", sql`(${table.kind} = 'personal' AND ${table.label} IS NOT NULL AND char_length(${table.label}) BETWEEN 1 AND 40 AND ${table.label} !~ '[[:cntrl:]]') OR (${table.kind} <> 'personal' AND ${table.label} IS NULL)`),
  check("credentials_digest_check", sql`octet_length(${table.digest}) = 32`),
  check("credentials_expiry_check", sql`${table.expiresAt} > ${table.createdAt}`),
]);

export const rateWindows = pgTable("rate_windows", {
  bucket: text().notNull(),
  subjectDigest: bytea("subject_digest").notNull(),
  minute: utc("minute").notNull(),
  hits: integer().notNull().default(1),
}, (table) => [
  primaryKey({ columns: [table.bucket, table.subjectDigest, table.minute] }),
  index("rate_windows_minute_idx").on(table.minute),
  check("rate_windows_hits_check", sql`${table.hits} > 0`),
  check("rate_windows_digest_check", sql`octet_length(${table.subjectDigest}) = 32`),
]);
