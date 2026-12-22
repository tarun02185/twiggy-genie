import { z } from "zod";
import { orderSchema } from "./checkout";
import { envelope } from "./discovery";

const input = z.strictObject({ order_id: z.uuid() });
const output = envelope(orderSchema);
export const orderTools = {
  track_order: { input, output },
  cancel_order: { input, output },
};
export const browserOrderAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("track") }),
  z.strictObject({ action: z.literal("cancel"), confirmed: z.literal(true) }),
]);
export type OrderAction = z.output<typeof browserOrderAction>;

export const deliverySteps = [
  { status: "PLACED", label: "Placed", seconds: 0 },
  { status: "ACCEPTED", label: "Accepted", seconds: 15 },
  { status: "PREPARING", label: "Preparing", seconds: 45 },
  { status: "OUT_FOR_DELIVERY", label: "Out for delivery", seconds: 90 },
  { status: "DELIVERED", label: "Delivered", seconds: 150 },
] as const;

export type OrderSummary = {
  order_id: string;
  restaurant_name: string;
  status: z.output<typeof orderSchema>["status"];
  total: number;
  placed_at: string;
};
