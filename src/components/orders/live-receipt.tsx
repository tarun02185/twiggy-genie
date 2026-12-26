"use client";

import { sessionFetch } from "../../lib/session-fetch";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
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

  const track = (
    <Link href={`/orders/${id}`} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-primary-foreground transition-colors hover:bg-primary-hover active:bg-primary-pressed">
      Track order <ArrowRight aria-hidden="true" className="size-5" />
    </Link>
  );
  return (
    <section aria-label="Order receipt" className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-[0_1px_2px_rgba(50,21,42,0.06)]">
      {order ? <OrderTracker initial={order} live={live} compact action={track} />
        : failed ? <div className="space-y-3"><p className="font-display text-3xl">Order placed</p><p className="text-base text-muted-foreground">The latest status couldn’t be loaded here. Open the order to check it.</p>{track}</div>
          : <div className="space-y-3" aria-busy="true"><p className="text-sm text-muted-foreground">Checking the order status…</p><div className="h-24 animate-pulse rounded-xl bg-stone" /></div>}
    </section>
  );
}
