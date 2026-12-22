import { z } from "zod";
import { cartSchema, dishSchema, envelope, filtersSchema, restaurantSchema } from "./discovery";
import { allergenSchema, citySchema, dietSchema } from "./identity";

export const approvalMode = z.enum(["genie", "personal", "eval"]);
export const reviewStatus = z.enum(["open", "denied", "stale", "expired", "consumed"]);
export const approvalCount = z.union([z.literal(1), z.literal(2)]);
export const stageInput = z.strictObject({ stage: approvalCount });
export const decisionInput = stageInput.extend({
  stage_nonce: z.string().regex(/^tg_stage_[A-Za-z0-9_-]{43}$/),
  decision: z.enum(["approve", "deny"]),
});

export const reviewSnapshot = z.strictObject({
  cart: cartSchema,
  restaurant: restaurantSchema,
  menu: z.array(dishSchema),
  hard: filtersSchema.omit({ query: true }),
  line_predicates: z.array(filtersSchema.omit({ query: true })),
  destination: z.strictObject({ city: citySchema, address: z.string().nullable(), lat: z.number().nullable(), lng: z.number().nullable() }),
  restrictions: z.strictObject({ diet: dietSchema, allergens: z.array(allergenSchema) }),
});
export type ReviewSnapshot = z.output<typeof reviewSnapshot>;

export const orderStatus = z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]);
export const orderSchema = z.strictObject({
  order_id: z.uuid(), status: orderStatus, total: z.number().int().positive(), items: cartSchema.shape.items,
  placed_at: z.iso.datetime(), eta: z.number().int().positive(), cancellable: z.boolean(),
});
export type Order = z.output<typeof orderSchema>;

export const checkoutTools = {
  preview_order: {
    input: z.strictObject({ expected_version: z.number().int().nonnegative().optional(), filters: filtersSchema.default({}) }),
    output: envelope(z.strictObject({
      confirmation_id: z.string(), cart: cartSchema, expires_at: z.iso.datetime(), mode: approvalMode,
      approval_url: z.url().nullable(), approvals_required: approvalCount,
    })),
  },
  place_order: {
    input: z.strictObject({
      confirmation_id: z.string().min(1).max(256),
      second_challenge: z.string().min(1).max(256).optional(), order_request_id: z.uuid().optional(),
    }),
    output: envelope(z.union([
      z.strictObject({ order: orderSchema }),
      z.strictObject({ next: z.literal("CONFIRM_AGAIN"), second_challenge: z.string(), total: z.number().int().positive(), expires_at: z.iso.datetime() }),
    ])),
  },
};
export type PreviewInput = z.output<typeof checkoutTools.preview_order.input>;
export type PlaceInput = z.output<typeof checkoutTools.place_order.input>;

export type Review = {
  id: string;
  snapshot: ReviewSnapshot;
  source: "genie" | "personal";
  label: string | null;
  status: z.output<typeof reviewStatus>;
  approved: number;
  required: z.output<typeof approvalCount>;
  expires_at: string;
  order_id: string | null;
};
