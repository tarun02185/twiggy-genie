import { z } from "zod";
import { openOrderClient } from "../../../../../server/browser-orders";
import { getWebContext } from "../../../../../server/chat-context";
import { problem } from "../../../../../server/http";
import { lastEventFor, streamOrder, trackingStreamEnabled } from "../../../../../server/order-events";
import { consumeRateWindow } from "../../../../../server/rate";
import { reviewProblem } from "../../../../../server/reviews";

export const runtime = "nodejs";
export const maxDuration = 60;

// A10: session-authenticated live tracking. Every stream starts from an owner-verified
// MCP track_order read with a fresh credential; inaccessible orders all look the same.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!trackingStreamEnabled()) return problem(404, "NOT_FOUND", "Live tracking is unavailable.");
  let client: Awaited<ReturnType<typeof openOrderClient>> | null = null;
  try {
    const identity = await getWebContext(request);
    const id = z.uuid().safeParse((await params).id);
    if (!id.success) return problem(404, "NOT_FOUND", "That order is unavailable.");
    const rate = await consumeRateWindow(identity.db, "order-events", identity.ownerId, 30);
    if (!rate.allowed) return problem(429, "RATE_LIMITED", "Live tracking is busy. Refresh to check the status.", { "Retry-After": String(rate.retryAfter) });

    const local = new AbortController();
    const signal = AbortSignal.any([request.signal, local.signal, AbortSignal.timeout(55_000)]);
    const opened = await openOrderClient(identity, signal);
    client = opened;
    const read = () => opened.run(id.data, { action: "track" });
    const initial = await read();
    const lastEventId = lastEventFor(id.data, request.headers.get("last-event-id"));
    const encoder = new TextEncoder();
    let closed = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (frame: string) => { if (!closed) controller.enqueue(encoder.encode(frame)); };
        void streamOrder(initial, lastEventId, { read, send, signal }).catch(() => undefined).finally(async () => {
          await opened.close().catch(() => undefined);
          if (!closed) {
            closed = true;
            controller.close();
          }
        });
      },
      cancel() {
        closed = true;
        local.abort();
      },
    });
    client = null;
    return new Response(body, { headers: {
      "Cache-Control": "no-store, no-transform", "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no",
    } });
  } catch (error) {
    await client?.close().catch(() => undefined);
    return reviewProblem(error);
  }
}
