"use client";

import { sessionFetch } from "../../lib/session-fetch";
import { ArrowRight, ChevronRight, ReceiptText } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { OrderSummary } from "../../contracts/orders";
import { indiaDateTime, rupees } from "../../lib/format";
import { Illustration } from "../brand/dish-art";
import { Button } from "../ui/button";
import { StatusPill } from "./status-pill";

type History = { orders: OrderSummary[]; next_cursor: string | null };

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
    <div className="mt-5">
      {!history.orders.length && (
        <div className="rounded-2xl border border-border bg-card p-6 text-center">
          <Illustration name="pot" className="mx-auto w-40" />
          <p className="mt-3 text-lg font-semibold">You have no orders yet.</p>
          <p className="mt-1 text-muted-foreground">Ask Genie for something you&apos;re craving and review it before ordering.</p>
        </div>
      )}
      {history.orders.length > 0 && <ul className="divide-y divide-border border-y border-border">{history.orders.map((order) => (
        <li key={order.order_id}>
          <Link href={`/orders/${order.order_id}`} className="group flex items-start gap-4 px-1 py-5 hover:bg-card sm:px-3">
            <ReceiptText aria-hidden="true" className="mt-1 size-7 shrink-0 stroke-[1.5]" />
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0 text-lg leading-6 font-semibold break-words">{order.restaurant_name}</span>
                <span className="text-lg font-semibold tabular-nums">{rupees.format(order.total)}</span>
              </div>
              <time dateTime={order.placed_at} className="mt-1 block text-base text-muted-foreground">{indiaDateTime(order.placed_at)}</time>
              <StatusPill status={order.status} className="mt-2" />
            </div>
            <ChevronRight aria-hidden="true" className="mt-1 size-5 shrink-0 transition-transform group-hover:translate-x-0.5" />
          </Link>
        </li>
      ))}</ul>}
      {history.next_cursor && <Button className="mt-4 w-full" variant="ghost" size="lg" disabled={busy} onClick={more}>{busy ? "Loading…" : "Load more"}</Button>}
      {notice && <p role="status" className="mt-2 text-sm text-danger">{notice}</p>}
      <Link href="/genie" className="mt-8 flex min-h-14 w-full items-center justify-center gap-2 rounded-xl bg-primary px-5 text-lg font-semibold text-primary-foreground hover:bg-primary-hover">
        Start another order<ArrowRight aria-hidden="true" className="size-5" />
      </Link>
    </div>
  );
}
