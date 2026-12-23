import { z } from "zod";
import { cartSchema, dishIdSchema, filtersSchema, offerSchema, toolErrorSchema } from "./discovery";
import { orderSchema } from "./checkout";

export const chatInput = z.strictObject({
  conversation_id: z.uuid(),
  client_id: z.uuid(),
  revision: z.number().int().nonnegative().max(2_147_483_647),
  text: z.string().max(2_000).trim().min(1),
  review_id: z.uuid().optional(),
  stage_nonce: z.string().max(256).optional(),
  selection: z.strictObject({
    kind: z.enum(["menu", "more", "choice", "switch", "revise_limit", "cancel"]),
    ref: z.string().min(1).max(100),
  }).optional(),
});

export const conversationState = z.strictObject({
  schemaVersion: z.literal(1),
  profileRevision: z.number().int().nonnegative(),
  cartVersion: z.number().int().nonnegative(),
  hard: filtersSchema.omit({ query: true }),
  soft: z.strictObject({ spice: z.literal("hot").optional(), light: z.boolean().optional(), cuisine: z.string().max(40).optional() }),
  choices: z.array(dishIdSchema).max(3),
  focus: dishIdSchema.nullable(),
  pending: z.discriminatedUnion("kind", [z.strictObject({
    kind: z.literal("switch"), dishId: dishIdSchema, quantity: z.number().int().min(1).max(50),
    version: z.number().int().nonnegative(), sessionId: z.string(), expiresAt: z.number().int(),
  }), z.strictObject({
    kind: z.literal("clarify"), action: z.enum(["add", "set", "increment", "remove"]), options: z.array(dishIdSchema).max(3),
    quantity: z.number().int().min(1).max(50), version: z.number().int().nonnegative(), expiresAt: z.number().int(),
  }), z.strictObject({
    kind: z.literal("cancel"), orderId: z.uuid(), version: z.number().int().nonnegative(), expiresAt: z.number().int(),
  }), z.strictObject({
    kind: z.literal("revise_limit"), id: z.uuid(), amount: z.number().int().nonnegative(), version: z.number().int().nonnegative(),
    sessionId: z.string(), expiresAt: z.number().int(),
  }), z.strictObject({
    kind: z.literal("restriction"), question: z.string().max(160), version: z.number().int().nonnegative(), expiresAt: z.number().int(),
  })]).nullable(),
  reviewId: z.uuid().nullable(),
  lastOrderId: z.uuid().nullable(),
  locale: z.enum(["en", "hi-Latn"]),
});

export const toolTrace = z.strictObject({
  name: z.enum(["search_restaurants", "get_menu", "view_cart", "add_to_cart", "remove_from_cart", "update_cart_item",
    "swap_cart_item", "preview_order", "track_order", "cancel_order", "place_order"]),
  phase: z.enum(["start", "end"]),
  elapsed_ms: z.number().int().nonnegative().optional(),
  code: z.string().optional(),
});

export const chatResult = z.strictObject({
  offers: z.array(offerSchema).max(3),
  cart: cartSchema.nullable(),
  review_id: z.uuid().optional(),
  order: orderSchema.optional(),
  error: toolErrorSchema.nullable(),
});

export const toolUsage = z.strictObject({
  models: z.array(z.strictObject({
    provider: z.enum(["groq", "fixture"]),
    model: z.string(),
    input_tokens: z.number().int().nonnegative().optional(),
    output_tokens: z.number().int().nonnegative().optional(),
    latency_ms: z.number().int().nonnegative(),
    outcome: z.enum(["ok", "invalid_proposal", "http_error", "timeout", "unavailable"]).optional(),
    http_status: z.number().int().min(100).max(599).optional(),
  })),
});

export type ChatInput = z.output<typeof chatInput>;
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
  next_cursor: string | null;
};

export type ChatEvents = {
  accepted: { turn_id: string; revision: number };
  tool: ToolTrace;
  text: { delta: string };
  choices: { offers: ChatResult["offers"] };
  cart: { cart: NonNullable<ChatResult["cart"]> };
  review: { review_id: string };
  order: { order: NonNullable<ChatResult["order"]> };
  error: { code: string; retryable: boolean };
  done: { revision: number };
};
