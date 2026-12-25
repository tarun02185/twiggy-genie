"use client";

import { sessionFetch } from "../../lib/session-fetch";
import Link from "next/link";
import { useState } from "react";
import { deliverySteps, type OrderSummary } from "../../contracts/orders";
import { Button } from "../ui/button";

type History = { orders: OrderSummary[]; next_cursor: string | null };
const amount = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

export function OrderHistory({ initial }: { initial: History }) {
  const [history, setHistory] = useState(initial);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  async function more() {
    if (busy || !history.next_cursor) return;
    setBusy(true);
    setNotice("");
    try {
      const result = await sessionFetch(`/api/orders?cursor=${encodeURIComponent(history.next_cursor)}`, { cache: "no-store" });
      if (!result.ok) throw new Error();
      const page = await result.json() as History;
      setHistory((current) => ({ orders: [...current.orders, ...page.orders], next_cursor: page.next_cursor }));
    } catch {
      setNotice("Could not load older orders. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 space-y-4">
      {!history.orders.length && <p className="text-muted-foreground">You have no orders yet.</p>}
      <ul className="space-y-2">{history.orders.map((order) => (
        <li key={order.order_id}>
          <Link href={`/orders/${order.order_id}`} className="block rounded-lg border border-border p-3 hover:bg-muted">
            <div className="flex justify-between gap-2 font-semibold"><span>{order.restaurant_name}</span><span>{amount.format(order.total)}</span></div>
            <div className="mt-1 flex flex-wrap justify-between gap-1 text-sm text-muted-foreground">
              <time dateTime={order.placed_at}>{new Date(order.placed_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</time>
              <span>{deliverySteps.find((step) => step.status === order.status)?.label ?? "Cancelled"}</span>
            </div>
          </Link>
        </li>
      ))}</ul>
      {history.next_cursor && <Button className="min-h-11" variant="outline" disabled={busy} onClick={more}>Load more</Button>}
      {notice && <p role="status" className="text-sm">{notice}</p>}
      <Link href="/genie" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">Start another order</Link>
    </div>
  );
}
