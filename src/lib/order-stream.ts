import type { Order } from "../contracts/checkout";
import { deliverySteps } from "../contracts/orders";

// Browser side of A10. The stream only reports status: a timer or event can
// disable a control, never authorize a cancellation or advance an order.

export type LiveStatus = Pick<Order, "order_id" | "status" | "cancellable" | "placed_at"> & { checked_at: string };
export type StreamEvent =
  | { name: "status"; id: string; data: LiveStatus }
  | { name: "verified"; data: { order_id: string; checked_at: string } }
  | { name: "end"; data: { reason: "terminal" | "window" | "unavailable" } };
export type StreamOutcome = "terminal" | "window" | "unavailable" | "denied" | "broken";

export const isTerminal = (status: Order["status"]) => status === "DELIVERED" || status === "CANCELLED";
const rank = (status: Order["status"]) => status === "CANCELLED" ? Infinity : deliverySteps.findIndex((step) => step.status === status);

/** Whether an update moves the card forward: terminal states hold, and older or repeated states are ignored. */
export function advances(current: Order["status"], next: Order["status"]) {
  return !isTerminal(current) && rank(next) > rank(current);
}

/** Read one tracking stream until it ends; returns why it ended. */
export async function readOrderStream(response: Response, onEvent: (event: StreamEvent) => void): Promise<StreamOutcome> {
  if (!response.body) return "broken";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return "broken";
      buffered += decoder.decode(part.value, { stream: true });
      const frames = buffered.split(/\r?\n\r?\n/);
      buffered = frames.pop() ?? "";
      for (const frame of frames) {
        const lines = frame.split(/\r?\n/);
        const name = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
        const id = lines.find((line) => line.startsWith("id:"))?.slice(3).trim() ?? "";
        const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
        if (!name || !data) continue;
        const parsed = JSON.parse(data);
        if (name === "status") onEvent({ name, id, data: parsed });
        else if (name === "verified") onEvent({ name, data: parsed });
        else if (name === "end") {
          onEvent({ name, data: parsed });
          return parsed.reason === "terminal" || parsed.reason === "window" ? parsed.reason : "unavailable";
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}
