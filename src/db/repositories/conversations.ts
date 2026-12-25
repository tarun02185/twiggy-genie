import { createHash } from "node:crypto";
import { z } from "zod";
import { cartSchema, dishIdSchema, filtersSchema } from "../../contracts/discovery";
import { mergeRestrictions } from "../../commerce/policy";
import { and, desc, eq, gt, lt, lte, or, sql } from "drizzle-orm";
import {
  chatResult, conversationState, toolTrace, toolUsage,
  type ChatInput, type ChatResult, type ConversationState, type PublicTurn, type ToolTrace, type ToolUsage, type TurnStatus,
} from "../../contracts/chat";
import { ChatError, type ChatContext } from "../../server/chat-context";
import type { Database } from "../client";
import { carts, conversations, orders, previews, profiles, receipts, turns } from "../schema";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type ConversationRow = typeof conversations.$inferSelect;
type TurnRow = typeof turns.$inferSelect;

const missing = () => new ChatError(404, "NOT_FOUND", "That conversation is unavailable.");
const roomScope = (ownerId: string, id: string) => and(eq(conversations.ownerId, ownerId), eq(conversations.id, id));
const turnScope = (ownerId: string, id: string) => and(eq(turns.ownerId, ownerId), eq(turns.conversationId, id));
const interrupted: ChatResult = {
  offers: [], cart: null,
  error: { code: "TURN_INTERRUPTED", message: "The reply was interrupted. Check your cart and reviews before continuing.", retryable: false },
};

export const swapLookup = z.strictObject({
  operation: z.literal("find_replacement"), source: dishIdSchema, lessSpicy: z.boolean(),
  expectedVersion: z.number().int().nonnegative(),
});
const controlPlan = z.strictObject({
  action: z.enum(["preview", "decide", "cancel"]), ref: z.uuid().nullable(),
  cartVersion: z.number().int().nonnegative(), hard: filtersSchema.omit({ query: true }),
});
export const editPlan = z.strictObject({
  operation: z.enum(["add_to_cart", "update_cart_item", "remove_from_cart", "swap_cart_item"]),
  focus: dishIdSchema.nullable(), hard: filtersSchema.omit({ query: true }),
  expectedVersion: z.number().int().nonnegative(), requestId: z.uuid(), lessSpicy: z.boolean().optional(),
  profileRevision: z.number().int().nonnegative().optional(),
  control: controlPlan.optional(),
  // An explicit customer revision of this conversation's price limits. Only the
  // Genie controller writes plans, after deterministic parsing of the user's own
  // words or an approved pending decision. null removes the limit.
  revision: z.strictObject({
    max_total: z.number().int().nonnegative().nullable().optional(),
    max_price: z.number().int().nonnegative().nullable().optional(),
  }).optional(),
});

export async function recordControl(context: ChatContext, turn: TurnRow, input: z.input<typeof controlPlan>) {
  const control = controlPlan.parse(input);
  const [saved] = await context.db.update(turns).set({
    plan: sql`coalesce(${turns.plan}, '{}'::jsonb) || ${JSON.stringify({ control })}::jsonb`,
  }).where(and(turnScope(context.ownerId, turn.conversationId), eq(turns.id, turn.id), eq(turns.status, "running"),
    gt(turns.leaseUntil, sql`clock_timestamp()`), sql`(${turns.plan}->'control') IS NULL`)).returning({ id: turns.id });
  if (!saved) throw new ChatError(409, "STALE_CONVERSATION", "Reload the conversation to check your order.");
}

export async function recordEdit(context: ChatContext, turn: TurnRow, input: z.input<typeof editPlan> | z.input<typeof swapLookup>) {
  const plan = input.operation === "find_replacement" ? swapLookup.parse(input)
    : editPlan.parse({ ...input, profileRevision: context.profileRevision });
  const [saved] = await context.db.update(turns).set({ plan }).where(and(
    turnScope(context.ownerId, turn.conversationId), eq(turns.id, turn.id), eq(turns.status, "running"),
    or(sql`${turns.plan} IS NULL`, sql`${turns.plan}->>'operation' = 'find_replacement'`), gt(turns.leaseUntil, sql`clock_timestamp()`),
  )).returning({ id: turns.id });
  if (!saved) throw new ChatError(409, "STALE_CONVERSATION", "Reload the conversation before editing the cart.");
}

export function initialState(context: Pick<ChatContext, "profileRevision" | "cartVersion">): ConversationState {
  return {
    schemaVersion: 1, profileRevision: context.profileRevision, cartVersion: context.cartVersion,
    hard: {}, soft: {}, choices: [], focus: null, pending: null, reviewId: null, lastOrderId: null, locale: "en",
    list: null, previousList: null, replace: null, budgetOrigin: null, caution: null, topic: null,
  };
}

export async function saveUncertainAttempt(context: ChatContext, turn: TurnRow, tools: ToolTrace[], usage: ToolUsage) {
  await context.db.update(turns).set({ toolSummary: toolTrace.array().parse(tools), usage: toolUsage.parse(usage) })
    .where(and(turnScope(context.ownerId, turn.conversationId), eq(turns.id, turn.id), eq(turns.status, "running"),
      gt(turns.leaseUntil, sql`clock_timestamp()`)));
}

function currentState(context: ChatContext, state: unknown): ConversationState {
  const saved = conversationState.safeParse(state);
  if (!saved.success) throw new ChatError(409, "STALE_CONVERSATION", "Start a new conversation to continue.");
  if (saved.data.profileRevision !== context.profileRevision || saved.data.cartVersion !== context.cartVersion) {
    // A cart change elsewhere keeps recommendation and menu lists (every add is
    // revalidated) but drops anything bound to the old cart: focus, pending
    // decisions, replacement mode and replacement lists. A profile change can
    // alter eligibility, so it clears all lists.
    const profileSame = saved.data.profileRevision === context.profileRevision;
    const keep = (list: ConversationState["list"]) => profileSame && list && list.kind !== "replacements" ? list : null;
    const list = keep(saved.data.list);
    // The thread language belongs to the conversation, not to the cart, so it survives too.
    return { ...initialState(context), hard: saved.data.hard, soft: saved.data.soft, lastOrderId: saved.data.lastOrderId, locale: saved.data.locale,
      budgetOrigin: saved.data.budgetOrigin, list, previousList: keep(saved.data.previousList),
      // An unresolved allergy is safety context, so it survives cart and profile changes.
      caution: saved.data.caution,
      // A cart change elsewhere (e.g. a card's Add button) makes the cart the latest topic.
      topic: saved.data.cartVersion !== context.cartVersion ? "cart" : list ? saved.data.topic : null,
      choices: list ? list.items.map((item) => item.id) : [],
      pending: saved.data.pending?.kind === "restriction" ? { ...saved.data.pending, version: context.cartVersion } : null };
  }
  return saved.data;
}

/** Conversation state for the owner's browser: unrevealed saved choices are server-only. */
export function publicState(state: ConversationState): ConversationState {
  const strip = (list: ConversationState["list"]) => {
    if (!list) return list;
    const visible = { ...list };
    delete visible.hidden;
    delete visible.basis;
    return visible;
  };
  return { ...state, list: strip(state.list), previousList: strip(state.previousList) };
}

function publicTurn(row: TurnRow): PublicTurn {
  return {
    id: row.id, user_text: row.userText, status: row.status,
    assistant_text: row.assistantText, result: row.result ? chatResult.parse(row.result) : null,
    tool_summary: toolTrace.array().parse(row.toolSummary),
  };
}

async function ownedRoom(tx: Transaction, ownerId: string, id: string): Promise<ConversationRow> {
  const [room] = await tx.select().from(conversations).where(roomScope(ownerId, id)).for("update");
  if (!room) throw missing();
  const [expired] = await tx.select().from(turns).where(and(
    turnScope(ownerId, id), eq(turns.status, "running"), lte(turns.leaseUntil, sql`clock_timestamp()`),
  )).for("update");
  if (!expired) return room;
  const state = conversationState.parse(room.state);
  const plan = editPlan.safeParse(expired.plan);
  const control = z.object({ control: controlPlan }).safeParse(expired.plan).data?.control;
  const [receipt] = plan.success ? await tx.select().from(receipts).where(and(
    eq(receipts.ownerId, ownerId), eq(receipts.requestId, plan.data.requestId), eq(receipts.operation, plan.data.operation),
  )) : [];
  const cart = receipt && cartSchema.parse(receipt.result);
  let assistantText = cart ? "Your cart edit was saved before the reply was interrupted. Check your cart to continue."
    : interrupted.error!.message;
  const output: ChatResult = cart ? { offers: [], cart, error: null } : { ...interrupted };
  if (control) {
    const reviewId = control.action === "preview" ? state.reviewId : control.action === "decide" ? control.ref : null;
    const [review] = reviewId ? await tx.select({ id: previews.id, status: previews.status }).from(previews).where(and(
      eq(previews.ownerId, ownerId), eq(previews.id, reviewId), eq(previews.conversationId, id),
    )) : [];
    if (review?.status === "consumed") {
      const [order] = await tx.select({ id: orders.id }).from(orders).where(and(eq(orders.ownerId, ownerId), eq(orders.previewId, review.id)));
      if (order) {
        state.lastOrderId = order.id;
        state.reviewId = null;
        output.error = null;
        assistantText = "Your order was placed. Open its receipt to track it.";
      }
    } else if (review?.status === "open" && state.reviewId === review.id) {
      output.review_id = review.id;
      output.error = null;
      assistantText = "Your order review is available. Check its current approval stage before continuing.";
    } else if (review?.status === "denied") {
      state.reviewId = null;
      output.error = null;
      assistantText = "Your order was declined. Your cart is still available.";
    } else if (control.action === "cancel" && control.ref) {
      const [order] = await tx.select({ at: orders.cancelledAt }).from(orders).where(and(eq(orders.ownerId, ownerId), eq(orders.id, control.ref)));
      if (order?.at) { output.error = null; assistantText = "Your order was cancelled."; }
    }
  }
  await tx.update(turns).set({
    status: "interrupted", leaseUntil: null, finishedAt: sql`clock_timestamp()`, assistantText,
    result: output,
  }).where(eq(turns.id, expired.id));
  const [updated] = await tx.update(conversations).set({
    revision: room.revision + 1,
    state: { ...state, pending: state.pending?.kind === "restriction" ? state.pending : null,
      ...(control && { hard: mergeRestrictions(state.hard, control.hard) }),
      ...(plan.success && { hard: cart ? plan.data.hard : mergeRestrictions(state.hard, plan.data.hard) }),
      ...(cart && plan.success && cart.version >= state.cartVersion && { cartVersion: cart.version, focus: plan.data.focus, choices: [] }) },
    updatedAt: sql`clock_timestamp()`,
  }).where(roomScope(ownerId, id)).returning();
  return updated;
}

export async function newConversation(context: ChatContext, options: { reuseEmpty?: boolean } = {}) {
  const create = (db: Pick<Database, "insert">) => db.insert(conversations).values({
    ownerId: context.ownerId, title: "New conversation", state: initialState(context),
  }).returning({ id: conversations.id, revision: conversations.revision });
  if (!options.reuseEmpty) return (await create(context.db))[0];
  // Welcome suggestions open the owner's latest untouched thread instead of adding another.
  // The owner row lock serialises concurrent page loads, so two tabs cannot both create one.
  return context.db.transaction(async (tx) => {
    await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, context.ownerId)).for("update");
    const [empty] = await tx.select({ id: conversations.id, revision: conversations.revision }).from(conversations)
      .where(and(eq(conversations.ownerId, context.ownerId), eq(conversations.revision, 0),
        sql`not exists (select 1 from ${turns} where ${turns.conversationId} = ${conversations.id} and ${turns.ownerId} = ${context.ownerId})`))
      .orderBy(desc(conversations.createdAt), desc(conversations.id)).limit(1);
    return empty ?? (await create(tx))[0];
  });
}

export async function listConversations(context: ChatContext, cursor?: string) {
  const scope = eq(conversations.ownerId, context.ownerId);
  const [boundary] = cursor ? await context.db.select().from(conversations).where(roomScope(context.ownerId, cursor)) : [];
  if (cursor && !boundary) throw missing();
  const rows = await context.db.select({
    id: conversations.id, title: conversations.title, revision: conversations.revision, updated_at: conversations.updatedAt,
  }).from(conversations)
    .where(and(scope, boundary ? or(
      lt(conversations.updatedAt, boundary.updatedAt),
      and(eq(conversations.updatedAt, boundary.updatedAt), lt(conversations.id, boundary.id)),
    ) : undefined))
    .orderBy(desc(conversations.updatedAt), desc(conversations.id)).limit(21);
  return { conversations: rows.slice(0, 20), next_cursor: rows.length > 20 ? rows[19].id : null };
}

export function getConversation(context: ChatContext, id: string, cursor?: string) {
  return context.db.transaction(async (tx) => {
    const row = await ownedRoom(tx, context.ownerId, id);
    const scope = turnScope(context.ownerId, id);
    const [boundary] = cursor ? await tx.select().from(turns).where(and(scope, eq(turns.id, cursor))) : [];
    if (cursor && !boundary) throw missing();
    const rows = await tx.select().from(turns).where(and(scope, boundary ? or(
      lt(turns.createdAt, boundary.createdAt),
      and(eq(turns.createdAt, boundary.createdAt), lt(turns.id, boundary.id)),
    ) : undefined)).orderBy(desc(turns.createdAt), desc(turns.id)).limit(21);
    const detail = {
      id: row.id,
      revision: row.revision,
      state: publicState(currentState(context, row.state)),
      turns: rows.slice(0, 20).reverse().map(publicTurn),
      next_cursor: rows.length > 20 ? rows[19].id : null,
    };
    if (context.mode === "web") {
      if (!detail.state.lastOrderId || cursor) return detail;
      // Includes button placements, which do not necessarily have a chat turn.
      const receipts = await tx.select({ id: orders.id }).from(orders).innerJoin(previews,
        and(eq(previews.id, orders.previewId), eq(previews.ownerId, orders.ownerId)))
        .where(and(eq(orders.ownerId, context.ownerId), eq(previews.conversationId, id)))
        .orderBy(desc(orders.placedAt), desc(orders.id)).limit(20);
      return { ...detail, receipt_ids: receipts.map(order => order.id).reverse() };
    }

    const evidenceRows = await tx.select({ usage: turns.usage, tools: turns.toolSummary }).from(turns).where(scope);
    const orderScope = eq(orders.ownerId, context.ownerId);
    const orderCount = await tx.$count(orders, orderScope);
    const [latest] = orderCount ? await tx.select({ id: orders.id }).from(orders).where(orderScope)
      .orderBy(desc(orders.placedAt), desc(orders.id)).limit(1) : [];
    return {
      ...detail,
      evidence: {
        order_count: orderCount, cart_version: context.cartVersion, last_order_id: latest?.id ?? null,
        turn_usage: { models: evidenceRows.flatMap((entry) => toolUsage.parse(entry.usage).models) },
        tool_count: evidenceRows.reduce((sum, entry) => sum + entry.tools.filter((tool) => tool.phase === "start").length, 0),
      },
    };
  });
}

export function claimTurn(context: ChatContext, input: ChatInput, safeText: string) {
  const digest = createHash("sha256").update(JSON.stringify(input)).digest();
  return context.db.transaction(async (tx) => {
    const room = await ownedRoom(tx, context.ownerId, input.conversation_id);
    const scope = turnScope(context.ownerId, room.id);
    const [previous] = await tx.select().from(turns).where(and(scope, eq(turns.clientId, input.client_id)));
    if (previous) {
      if (!previous.inputDigest.equals(digest)) return { kind: "error", error: new ChatError(409, "KEY_REUSE", "That request ID was used with different input.") } as const;
      if (previous.status === "running") return { kind: "error", error: new ChatError(409, "TURN_BUSY", "That search is still running.") } as const;
      return { kind: "replay", row: publicTurn(previous), revision: previous.baseRevision + 1 } as const;
    }
    // Welcome suggestions only ever open an untouched thread.
    if (input.selection?.kind === "welcome" && room.revision !== 0) {
      return { kind: "error", error: new ChatError(409, "WELCOME_UNAVAILABLE", "This conversation has already started.") } as const;
    }
    if (room.revision !== input.revision) return {
      kind: "error",
      error: new ChatError(409, "STALE_CONVERSATION", "Reload the conversation before trying again.", { revision: room.revision }),
    } as const;
    const [running] = await tx.select({ id: turns.id }).from(turns).where(and(scope, eq(turns.status, "running")));
    if (running) return { kind: "error", error: new ChatError(409, "TURN_BUSY", "Another search is already running in this conversation.") } as const;
    const state = currentState(context, room.state);
    const recent = await tx.select({ result: turns.result }).from(turns).where(and(scope, eq(turns.status, "complete")))
      .orderBy(desc(turns.createdAt), desc(turns.id)).limit(12);
    const [turn] = await tx.insert(turns).values({
      ownerId: context.ownerId, conversationId: room.id, clientId: input.client_id, baseRevision: room.revision,
      inputDigest: digest, userText: safeText, status: "running",
      leaseUntil: sql`clock_timestamp() + interval '45 seconds'`,
    }).returning();
    // Offers shown in recent turns, newest first, so saved numbered choices can be restored without a new search.
    const shown = new Map<string, NonNullable<ChatResult["offers"]>[number]>();
    for (const row of recent) for (const offer of row.result?.offers ?? []) if (!shown.has(offer.best.dish_id)) shown.set(offer.best.dish_id, offer);
    const choices = state.choices.flatMap((id) => {
      const offer = shown.get(id);
      return offer ? [offer] : [];
    });
    return { kind: "new", turn, state, choices, shown, revision: room.revision } as const;
  });
}

export function finishTurn(context: ChatContext, turn: TurnRow, result: {
  status: Exclude<TurnStatus, "running">; assistantText: string | null; output: ChatResult;
  tools: ToolTrace[]; usage: ToolUsage; state: ConversationState;
}) {
  return context.db.transaction(async (tx) => {
    const scope = roomScope(context.ownerId, turn.conversationId);
    const [room] = await tx.select({ revision: conversations.revision }).from(conversations).where(scope).for("update");
    if (!room || room.revision !== turn.baseRevision || !turn.leaseUntil) return null;
    const [current] = await tx.select({ profileRevision: profiles.revision, cartVersion: carts.version })
      .from(profiles).leftJoin(carts, eq(carts.ownerId, profiles.id)).where(eq(profiles.id, context.ownerId));
    if (!current) return null;
    const currentCartVersion = current.cartVersion ?? 0;
    const changed = current.profileRevision !== result.state.profileRevision || currentCartVersion !== result.state.cartVersion;
    const actual = changed ? {
      ...result,
      assistantText: "Your profile or cart changed during the search. Try again with the current settings.",
      output: { offers: [], cart: null, error: { code: "STALE_CONTEXT", message: "Review your current settings and try again.", retryable: false } },
      state: { ...initialState({ profileRevision: current.profileRevision, cartVersion: currentCartVersion }), hard: result.state.hard,
        soft: result.state.soft, lastOrderId: result.state.lastOrderId, locale: result.state.locale,
          caution: result.state.caution, budgetOrigin: result.state.budgetOrigin,
          pending: result.state.pending?.kind === "restriction" ? { ...result.state.pending, version: currentCartVersion } : null },
      status: "failed" as const,
    } : result;
    const [saved] = await tx.update(turns).set({
      status: actual.status, assistantText: actual.assistantText, result: actual.output, toolSummary: actual.tools,
      usage: actual.usage, leaseUntil: null, finishedAt: sql`clock_timestamp()`,
    }).where(and(
      turnScope(context.ownerId, turn.conversationId), eq(turns.id, turn.id), eq(turns.status, "running"),
      eq(turns.leaseUntil, turn.leaseUntil), gt(turns.leaseUntil, sql`clock_timestamp()`),
    )).returning({ id: turns.id });
    if (!saved) return null;
    const revision = room.revision + 1;
    const firstOffer = actual.output.offers[0];
    await tx.update(conversations).set({
      state: conversationState.parse(actual.state), revision, updatedAt: sql`clock_timestamp()`,
      ...(room.revision === 0 && firstOffer ? { title: firstOffer.best.name.slice(0, 72) } : {}),
    }).where(scope);
    return { revision, output: actual.output, assistant: actual.assistantText };
  });
}
