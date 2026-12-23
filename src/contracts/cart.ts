import { z } from "zod";
import { cartSchema, dishIdSchema, envelope, filtersSchema } from "./discovery";

const write = {
  expected_version: z.number().int().nonnegative().optional(),
  request_id: z.uuid().optional(),
};
const quantity = z.number().int().min(1).max(50);
const filters = filtersSchema.default({});
// Extra dishes added in the same atomic change: every line is validated together
// against the projected basket, and either all are added or none are.
const additionalItems = z.array(z.strictObject({ dish_id: dishIdSchema, quantity })).min(1).max(4);

export const cartTools = {
  add_to_cart: {
    input: z.strictObject({ ...write, dish_id: dishIdSchema, quantity: quantity.default(1), filters, replace_cart: z.boolean().default(false),
      additional_items: additionalItems.optional() }),
    output: envelope(cartSchema),
  },
  update_cart_item: {
    input: z.strictObject({ ...write, dish_id: dishIdSchema, quantity, filters, revision_ref: z.uuid().optional() }),
    output: envelope(cartSchema),
  },
  remove_from_cart: {
    input: z.strictObject({ ...write, dish_id: dishIdSchema }),
    output: envelope(cartSchema),
  },
  swap_cart_item: {
    input: z.strictObject({ ...write, dish_id: dishIdSchema, replacement_id: dishIdSchema, filters }),
    output: envelope(cartSchema),
  },
};

export type CartTool = keyof typeof cartTools;
export type CartMutation = {
  [Name in CartTool]: { name: Name; args: z.output<(typeof cartTools)[Name]["input"]> };
}[CartTool];

const action = { conversation_id: z.uuid(), client_id: z.uuid() };
const version = { expected_version: z.number().int().nonnegative() };
export const browserCartAction = z.discriminatedUnion("action", [
  z.strictObject({ ...action, conversation_id: z.uuid().optional(), action: z.literal("view"), args: z.strictObject({}) }),
  z.strictObject({ ...action, action: z.literal("add"), args: z.strictObject({
    ...version, dish_id: dishIdSchema, quantity: quantity.default(1), replace_cart: z.boolean().default(false),
  }) }),
  z.strictObject({ ...action, action: z.literal("set"), args: z.strictObject({ ...version, dish_id: dishIdSchema, quantity }) }),
  z.strictObject({ ...action, action: z.literal("remove"), args: z.strictObject({ ...version, dish_id: dishIdSchema }) }),
  z.strictObject({ ...action, action: z.literal("swap"), args: z.strictObject({ ...version, dish_id: dishIdSchema, replacement_id: dishIdSchema }) }),
  z.strictObject({ ...action, action: z.literal("preview"), args: z.strictObject(version) }),
]);
export type BrowserCartAction = z.input<typeof browserCartAction>;
