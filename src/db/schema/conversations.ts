import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { z } from "zod";
import type { ChatResult, ToolTrace, ToolUsage, TurnStatus, conversationState } from "../../contracts/chat";
import { bytea } from "./bytes";
import { profiles } from "./identity";

const utc = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });

export const conversations = pgTable("conversations", {
  id: uuid().primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
  title: text().notNull(),
  revision: integer().notNull().default(0),
  // Stored states may predate optional fields; every read parses through conversationState.
  state: jsonb().$type<z.input<typeof conversationState>>().notNull(),
  createdAt: utc("created_at").notNull().defaultNow(),
  updatedAt: utc("updated_at").notNull().defaultNow(),
}, (table) => [
  unique("conversations_owner_id_id_unique").on(table.ownerId, table.id),
  index("conversations_owner_updated_idx").on(table.ownerId, table.updatedAt.desc(), table.id.desc()),
  check("conversations_revision_check", sql`${table.revision} >= 0`),
  check("conversations_state_check", sql`jsonb_typeof(${table.state}) = 'object'`),
]);

export const turns = pgTable("turns", {
  id: uuid().primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull(),
  conversationId: uuid("conversation_id").notNull(),
  clientId: uuid("client_id").notNull(),
  baseRevision: integer("base_revision").notNull(),
  inputDigest: bytea("input_digest").notNull(),
  userText: text("user_text").notNull(),
  status: text().$type<TurnStatus>().notNull(),
  plan: jsonb(),
  assistantText: text("assistant_text"),
  result: jsonb().$type<ChatResult>(),
  toolSummary: jsonb("tool_summary").$type<ToolTrace[]>().notNull().default([]),
  usage: jsonb().$type<ToolUsage>().notNull().default({ models: [] }),
  leaseUntil: utc("lease_until"),
  createdAt: utc("created_at").notNull().defaultNow(),
  finishedAt: utc("finished_at"),
}, (table) => [
  foreignKey({
    name: "turns_owner_conversation_fk", columns: [table.ownerId, table.conversationId],
    foreignColumns: [conversations.ownerId, conversations.id],
  }).onDelete("cascade"),
  unique("turns_owner_conversation_client_unique").on(table.ownerId, table.conversationId, table.clientId),
  uniqueIndex("turns_running_unique").on(table.ownerId, table.conversationId).where(sql`${table.status} = 'running'`),
  index("turns_owner_conversation_created_idx").on(table.ownerId, table.conversationId, table.createdAt.desc(), table.id.desc()),
  check("turns_base_revision_check", sql`${table.baseRevision} >= 0`),
  check("turns_digest_check", sql`octet_length(${table.inputDigest}) = 32`),
  check("turns_status_check", sql`${table.status} IN ('running','complete','failed','interrupted')`),
  check("turns_lease_check", sql`(${table.status} = 'running' AND ${table.leaseUntil} IS NOT NULL AND ${table.finishedAt} IS NULL) OR (${table.status} <> 'running' AND ${table.leaseUntil} IS NULL AND ${table.finishedAt} IS NOT NULL)`),
]);
