import { z } from "zod";
import { cartSchema, dishIdSchema, filtersSchema, mealSchema, offerSchema, restaurantIdSchema, searchPreferencesSchema, toolErrorSchema } from "./discovery";
import { orderSchema } from "./checkout";
import { allergenSchema } from "./identity";

export const chatInput = z.strictObject({
  conversation_id: z.uuid(),
  client_id: z.uuid(),
  revision: z.number().int().nonnegative().max(2_147_483_647),
  text: z.string().max(2_000).trim().min(1),
  review_id: z.uuid().optional(),
  stage_nonce: z.string().max(256).optional(),
  // P07.9: the signed voice draft reference from /api/voice/transcribe. It marks the text as
  // voice-originated (never an approval) and cannot be combined with review fields.
  voice_draft: z.string().min(16).max(600).optional(),
  selection: z.strictObject({
    kind: z.enum(["menu", "more", "choice", "switch", "revise_limit", "cancel", "replace", "action", "welcome"]),
    ref: z.string().min(1).max(100),
  }).optional(),
});

const count = z.number().int().nonnegative();
// A compact, persisted snapshot of one displayed item so "the cheaper one" or
// "the second option" resolves after a reload without re-reading old turns.
// Owner-facing recommendation labels. Each needs evidence for the exact dish ID.
export const reorderBadge = z.enum(["Your usual", "Ordered last time", "Ordered before"]);
export const listItem = z.strictObject({
  id: dishIdSchema, name: z.string().max(160), restaurant_id: restaurantIdSchema, restaurant: z.string().max(160),
  price: count, spice: z.number().int().min(0).max(5), rating: z.number().min(0).max(5), eta: z.number().int().positive(),
  // P07.6: rendered explanation text only (never reason codes or private evidence).
  reason: z.string().max(140).optional(), badge: reorderBadge.optional(),
});
// An unrevealed choice in a saved batch. Server-side only; stripped from public responses.
export const savedOffer = z.strictObject({ offer: offerSchema, reason: z.string().max(140).optional() });
export const listKinds = z.enum(["recommendations", "menu", "replacements"]);
export const activeList = z.strictObject({
  kind: listKinds,
  items: z.array(listItem).max(60),
  // How to fetch the next page or show the list again. Hard limits come from state.hard at use time.
  request: z.strictObject({
    query: z.string().max(100).optional(), prefer: searchPreferencesSchema.optional(), restaurantId: restaurantIdSchema.optional(),
    source: dishIdSchema.optional(), lessSpicy: z.boolean().optional(), group: z.enum(["restaurant", "dish"]).optional(),
    // Temporary filters for this list only (e.g. cheaper than the current dish). Never persisted as hard limits.
    extra: filtersSchema.omit({ query: true }).optional(),
    // Dish bases or families the customer excluded for this request ("no dosa today").
    exclude: z.array(z.string().max(60)).max(6).optional(),
  }),
  next_offset: count.nullable(),
  total: count.optional(),
  matching: count.optional(),
  title: z.string().max(200),
  // P07.6 saved batch: ranked choices fetched once and revealed 10, 10, then 5.
  // `items` are the revealed choices; `hidden` are not yet selectable.
  hidden: z.array(savedOffer).max(25).optional(),
  // The restrictions the batch was ranked under; a change invalidates the hidden part.
  basis: z.string().max(2_000).optional(),
  welcome: z.boolean().optional(),
  // Number of the first option revealed by the latest "show more", so "the first of the new
  // ones" can point into it while plain ordinals keep the stable displayed numbering.
  batchStart: z.number().int().min(1).max(60).optional(),
});
const extraLines = z.array(z.strictObject({ dishId: dishIdSchema, quantity: z.number().int().min(1).max(50) })).max(4);
const followUp = z.strictObject({
  action: z.enum(["add", "set", "swap"]), dishId: dishIdSchema, quantity: z.number().int().min(1).max(50),
  replacement: dishIdSchema.optional(), lessSpicy: z.boolean().optional(), name: z.string().max(160), extra: extraLines.optional(),
});

export const conversationState = z.strictObject({
  schemaVersion: z.literal(1),
  profileRevision: z.number().int().nonnegative(),
  cartVersion: z.number().int().nonnegative(),
  hard: filtersSchema.omit({ query: true }),
  soft: z.strictObject({ spice: z.enum(["hot", "mild"]).optional(), light: z.boolean().optional(), cuisine: z.string().max(40).optional(),
    meal: mealSchema.optional() }),
  choices: z.array(dishIdSchema).max(60),
  focus: dishIdSchema.nullable(),
  pending: z.discriminatedUnion("kind", [z.strictObject({
    kind: z.literal("switch"), dialog: z.literal(true).optional(), dishId: dishIdSchema, quantity: z.number().int().min(1).max(50),
    version: z.number().int().nonnegative(), sessionId: z.string(), expiresAt: z.number().int(), extra: extraLines.optional(),
  }), z.strictObject({
    kind: z.literal("clarify"), action: z.enum(["add", "set", "increment", "remove"]), options: z.array(dishIdSchema).max(60), reviewAfterChoice: z.literal(true).optional(),
    quantity: z.number().int().min(1).max(50), version: z.number().int().nonnegative(), expiresAt: z.number().int(),
  }), z.strictObject({
    kind: z.literal("cancel"), orderId: z.uuid(), version: z.number().int().nonnegative(), expiresAt: z.number().int(),
  }), z.strictObject({
    kind: z.literal("revise_limit"), id: z.uuid(), amount: z.number().int().nonnegative().nullable(), version: z.number().int().nonnegative(),
    sessionId: z.string(), expiresAt: z.number().int(), key: z.enum(["max_total", "max_price"]).optional(), then: followUp.optional(),
  }), z.strictObject({
    kind: z.literal("restriction"), question: z.string().max(160), version: z.number().int().nonnegative(), expiresAt: z.number().int(),
  })]).nullable(),
  reviewId: z.uuid().nullable(),
  lastOrderId: z.uuid().nullable(),
  locale: z.enum(["en", "hi-Latn"]),
  // P07.5 additions are optional with defaults so older saved threads still load.
  list: activeList.nullable().default(null),
  previousList: activeList.nullable().default(null),
  replace: z.strictObject({
    dishId: dishIdSchema, name: z.string().max(160), quantity: z.number().int().min(1).max(50), restaurantId: restaurantIdSchema,
  }).nullable().default(null),
  budgetOrigin: z.enum(["message", "revision"]).nullable().default(null),
  // An allergy the customer mentioned but has not resolved (e.g. "nuts" without
  // saying peanuts or tree nuts). Reads leave these allergens out and writes of a
  // dish that declares one need clarification first. Never weakens a restriction.
  caution: z.strictObject({ avoid: z.array(allergenSchema).min(1).max(7), question: z.string().max(160) }).nullable().default(null),
  // Which the customer touched last: a displayed list or the cart. Anchors relative requests.
  topic: z.enum(["list", "cart"]).nullable().default(null),
});

export const toolTrace = z.strictObject({
  name: z.enum(["search_restaurants", "get_menu", "view_cart", "add_to_cart", "remove_from_cart", "update_cart_item",
    "swap_cart_item", "preview_order", "track_order", "cancel_order", "place_order"]),
  phase: z.enum(["start", "end"]),
  elapsed_ms: z.number().int().nonnegative().optional(),
  code: z.string().optional(),
});

export const chatAction = z.strictObject({
  kind: z.enum(["approve", "decline", "cheaper", "profile", "cancel_replace", "more", "search_elsewhere"]),
  label: z.string().max(80),
});

export const chatResult = z.strictObject({
  offers: z.array(offerSchema).max(25),
  list: z.strictObject({
    kind: listKinds, start: z.number().int().min(1), title: z.string().max(200),
    total: count.optional(), matching: count.optional(), next_offset: count.nullable(),
    restaurant_id: restaurantIdSchema.optional(),
    replacing: z.strictObject({ dish_id: dishIdSchema, name: z.string().max(160), quantity: z.number().int().min(1).max(50) }).optional(),
    welcome: z.boolean().optional(),
  }).optional(),
  // P07.6: owner-visible explanations for the offers shown in this turn.
  reasons: z.array(z.strictObject({ dish_id: dishIdSchema, text: z.string().max(140), badge: reorderBadge.optional() })).max(25).optional(),
  actions: z.array(chatAction).max(4).optional(),
  cart: cartSchema.nullable(),
  review_id: z.uuid().optional(),
  order: orderSchema.optional(),
  error: toolErrorSchema.nullable(),
});

export const toolUsage = z.strictObject({
  models: z.array(z.strictObject({
    provider: z.enum(["google", "groq", "fixture"]),
    model: z.string(),
    input_tokens: z.number().int().nonnegative().optional(),
    output_tokens: z.number().int().nonnegative().optional(),
    latency_ms: z.number().int().nonnegative(),
    // "unconfigured": the provider has no server credential, so the next one in the chain was used.
    outcome: z.enum(["ok", "invalid_proposal", "http_error", "timeout", "unavailable", "unconfigured"]).optional(),
    http_status: z.number().int().min(100).max(599).optional(),
  })),
  // P07.9: set when the turn's text came from a voice draft.
  input: z.literal("voice").optional(),
});

export type ChatInput = z.output<typeof chatInput>;
export type ActiveList = z.output<typeof activeList>;
export type ListItem = z.output<typeof listItem>;
export type ChatAction = z.output<typeof chatAction>;
export type ConversationState = z.output<typeof conversationState>;
export type ChatResult = z.output<typeof chatResult>;
export type ToolTrace = z.output<typeof toolTrace>;
export type ToolUsage = z.output<typeof toolUsage>;
export type TurnStatus = "running" | "complete" | "failed" | "interrupted";
export type PublicTurn = {
  id: string;
  user_text: string;
  status: TurnStatus;
  assistant_text: string | null;
  result: ChatResult | null;
  tool_summary: ToolTrace[];
};
export type ConversationDetail = {
  id: string;
  revision: number;
  state: ConversationState;
  turns: PublicTurn[];
  receipt_ids?: string[];
  next_cursor: string | null;
};

export type ChatEvents = {
  eval_review: NonNullable<import("../mcp/client").ToolOutput<"preview_order">["data"]>;
  accepted: { turn_id: string; revision: number };
  tool: ToolTrace;
  text: { delta: string };
  choices: { offers: ChatResult["offers"]; list?: ChatResult["list"]; actions?: ChatResult["actions"]; reasons?: ChatResult["reasons"] };
  cart: { cart: NonNullable<ChatResult["cart"]> };
  review: { review_id: string };
  order: { order: NonNullable<ChatResult["order"]> };
  error: { code: string; retryable: boolean };
  done: { revision: number };
};
