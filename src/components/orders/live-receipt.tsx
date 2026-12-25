"use client";

import { sessionFetch } from "../../lib/session-fetch";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { Order } from "../../contracts/checkout";
import { OrderTracker } from "./order-tracker";

/** The chat's receipt card for the latest order: the same tracker as the order page, keyed by order ID. */
export function LiveReceipt({ id, placed, live }: { id: string; placed: Order | null; live: boolean }) {
  const [order, setOrder] = useState<Order | null>(placed?.order_id === id ? placed : null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (order) return;
    const abort = new AbortController();
    const start = window.setTimeout(async () => {
      try {
        const response = await sessionFetch(`/api/orders/${id}/action`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "track" }), signal: abort.signal,
        });
        const result = await response.json() as { data?: Order };
        if (!response.ok || !result.data) throw new Error("unavailable");
        if (!abort.signal.aborted) setOrder(result.data);
      } catch {
        if (!abort.signal.aborted) setFailed(true);
      }
    }, 0);
    return () => { window.clearTimeout(start); abort.abort(); };
  }, [id, order]);

  return (
    <section aria-label="Order receipt" className="space-y-3 rounded-lg border border-border p-3">
      <p>Order placed. <Link href={`/orders/${id}`} className="font-semibold text-primary underline">Track order</Link></p>
      {order ? <OrderTracker initial={order} live={live} compact />
        : !failed && <p className="text-sm text-muted-foreground">Checking the order status…</p>}
    </section>
  );
}
