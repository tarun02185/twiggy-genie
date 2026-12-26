// A10 live tracking (P07.8, approved bonus G3). One bounded SSE stream per open
// receipt: an authoritative MCP track_order snapshot, then changes only. The
// stream reads status; it never cancels, places, or calls a model or speech.

import type { Order } from "../contracts/checkout";
import { deliverySteps } from "../contracts/orders";

const on = (value: string | undefined) => /^(?:1|true|on|yes)$/i.test(value?.trim() ?? "");
export const trackingStreamEnabled = () => on(process.env.ENABLE_TRACKING_STREAM);

export const STREAM_MS = 45_000;
export const HEARTBEAT_MS = 15_000;
export const POLL_MS = 5_000;
/** Read just after a transition boundary, so the server clock has passed it. */
const MARGIN_MS = 250;
/** A read that lands before the expected transition (clock skew) is retried once a second. */
const SKEW_RETRY_MS = 1_000;

export type Snapshot = Pick<Order, "order_id" | "status" | "cancellable" | "placed_at">;
export type EndReason = "terminal" | "window" | "unavailable";
const statuses = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"] as const;

export const terminal = (status: Order["status"]) => status === "DELIVERED" || status === "CANCELLED";
export const eventId = (snapshot: Pick<Snapshot, "order_id" | "status">) => `${snapshot.order_id}:${snapshot.status}`;

/** A browser-supplied Last-Event-ID only suppresses a repeat; it never grants access or sets state. */
export function lastEventFor(orderId: string, raw: string | null): string | null {
  if (!raw) return null;
  const [id, status, extra] = raw.trim().split(":");
  return id === orderId && extra === undefined && (statuses as readonly string[]).includes(status) ? `${id}:${status}` : null;
}

/** The status the simulator should report at `now`, ignoring cancellation. */
export function expectedStatus(placedAt: number, now: number): Order["status"] {
  const elapsed = (now - placedAt) / 1_000;
  return deliverySteps.findLast((step) => elapsed >= step.seconds)?.status ?? "PLACED";
}

const rank = (status: Order["status"]) => deliverySteps.findIndex((step) => step.status === status);

/** When to read next: every five seconds while cancellable, and just after the next transition. */
export function nextCheck(snapshot: Snapshot, now: number): number {
  if (terminal(snapshot.status)) return Infinity;
  const placedAt = Date.parse(snapshot.placed_at);
  if (rank(snapshot.status) < rank(expectedStatus(placedAt, now))) return now + SKEW_RETRY_MS;
  const step = deliverySteps.find((candidate) => placedAt + candidate.seconds * 1_000 > now);
  const boundary = step ? placedAt + step.seconds * 1_000 + MARGIN_MS : Infinity;
  if (!snapshot.cancellable) return boundary;
  const poll = now + POLL_MS;
  // One read when the five-second check and a boundary nearly coincide.
  return boundary - poll < SKEW_RETRY_MS ? boundary : Math.min(poll, boundary);
}

export type StreamDeps = {
  read: () => Promise<Snapshot>;
  send: (frame: string) => void;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  signal: AbortSignal;
};

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) return resolve();
  const timer = setTimeout(done, Math.max(0, ms));
  function done() { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); }
  signal.addEventListener("abort", done, { once: true });
});

export function statusFrame(snapshot: Snapshot, checkedAt: number) {
  const data = { order_id: snapshot.order_id, status: snapshot.status, cancellable: snapshot.cancellable,
    placed_at: snapshot.placed_at, checked_at: new Date(checkedAt).toISOString() };
  return `id: ${eventId(snapshot)}\nevent: status\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Stream one order from an already verified snapshot. Emits the snapshot (or a
 * `verified` note when the browser already holds that state), then changes only,
 * with a heartbeat every 15 s, and ends within 45 s. Holds no database work while waiting.
 */
export async function streamOrder(initial: Snapshot, lastEventId: string | null, deps: StreamDeps): Promise<EndReason | "closed"> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? pause;
  const deadline = now() + STREAM_MS;
  let current = initial;
  let sent = lastEventId;
  let quiet = now();
  const emit = (snapshot: Snapshot) => {
    const checked = now();
    if (eventId(snapshot) === sent) {
      deps.send(`event: verified\ndata: ${JSON.stringify({ order_id: snapshot.order_id, checked_at: new Date(checked).toISOString() })}\n\n`);
    } else {
      sent = eventId(snapshot);
      deps.send(statusFrame(snapshot, checked));
    }
    quiet = checked;
  };
  const end = (reason: EndReason) => {
    deps.send(`event: end\ndata: ${JSON.stringify({ reason })}\n\n`);
    return reason;
  };

  emit(current);
  // A heartbeat or an early timer wake must not postpone a scheduled read.
  let due = nextCheck(current, now());
  while (!terminal(current.status)) {
    const wake = Math.min(due, quiet + HEARTBEAT_MS, deadline);
    await sleep(wake - now(), deps.signal);
    if (deps.signal.aborted) return "closed";
    if (now() >= deadline && due > deadline) return end("window");
    if (now() >= due) {
      let next: Snapshot;
      try {
        next = await deps.read();
      } catch {
        return deps.signal.aborted ? "closed" : end("unavailable");
      }
      if (deps.signal.aborted) return "closed";
      // A terminal state is final: a later read can never move it back.
      if (next.order_id === current.order_id) {
        if (next.status !== current.status || next.cancellable !== current.cancellable) emit(next);
        current = next;
      }
      due = nextCheck(current, now());
    }
    if (now() >= deadline) return terminal(current.status) ? end("terminal") : end("window");
    if (now() - quiet >= HEARTBEAT_MS) {
      deps.send(": heartbeat\n\n");
      quiet = now();
    }
  }
  return end("terminal");
}
