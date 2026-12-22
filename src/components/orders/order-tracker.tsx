"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Order } from "../../contracts/checkout";
import { deliverySteps, type OrderAction } from "../../contracts/orders";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { Button } from "../ui/button";

const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
type Response = { data?: Order; error?: { code: string; message: string } };

export function OrderTracker({ initial }: { initial: Order }) {
  const [order, setOrder] = useState(initial);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const lock = useRef(false);
  const endpoint = `/api/orders/${initial.order_id}/action`;
  const terminal = order.status === "CANCELLED" || order.status === "DELIVERED";
  const request = useCallback(async (action: OrderAction) => {
    const response = await fetch(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action),
    });
    const result = await response.json() as Response;
    if (!response.ok || !result.data) throw new Error(result.error?.message ?? "Order status is unavailable.");
    return result.data;
  }, [endpoint]);

  const refresh = useCallback(async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      setOrder(await request({ action: "track" }));
      setNotice("");
    } catch {
      setNotice("Showing the last known status. Refresh to check for an update.");
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }, [request]);

  useEffect(() => {
    if (terminal || confirm) return;
    let checks = 0;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && ++checks <= 16) void refresh();
      if (checks >= 16) window.clearInterval(timer);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [confirm, refresh, terminal]);

  async function cancel() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice("");
    try {
      setOrder(await request({ action: "cancel", confirmed: true }));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not cancel this order.");
      try { setOrder(await request({ action: "track" })); } catch { /* The last known state remains visible. */ }
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }

  const step = deliverySteps.findIndex((stage) => stage.status === order.status);
  const label = deliverySteps[step]?.label ?? "Cancelled";
  return (
    <div className="mt-4 space-y-4">
      <p className="text-sm text-muted-foreground">Simulated delivery · {order.eta} min quoted ETA</p>
      <p role="status" className="text-lg font-semibold">{label}</p>
      {step >= 0 && <ol className="space-y-2 border-l border-border pl-4" aria-label="Accelerated delivery timeline">
        {deliverySteps.map((stage, index) => (
          <li key={stage.status} aria-current={index === step ? "step" : undefined}
            className={index <= step ? "font-semibold text-foreground" : "text-muted-foreground"}>
            {stage.label} <span className="text-sm font-normal text-muted-foreground">· {stage.seconds}s</span>
          </li>
        ))}
      </ol>}
      <ul aria-label="Ordered items" className="space-y-2">{order.items.map((line) => (
        <li className="flex justify-between gap-2" key={line.dish_id}>
          <span>{line.quantity} × {line.name}</span><span>{rupees.format(line.subtotal)}</span>
        </li>
      ))}</ul>
      <p className="flex justify-between gap-2 border-t border-border pt-2 font-bold"><span>Total</span><span>{rupees.format(order.total)}</span></p>
      <div className="flex flex-wrap items-center gap-2">
        <Button className="min-h-11" variant="outline" disabled={busy} onClick={refresh}>Refresh status</Button>
        {order.cancellable && <Button className="min-h-11" variant="destructive" disabled={busy} onClick={() => setConfirm(true)}>Cancel order</Button>}
        <Link href="/orders" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">Order history</Link>
      </div>
      {notice && <p role="status" className="text-sm">{notice}</p>}
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this order?</AlertDialogTitle>
            <AlertDialogDescription>Order {order.order_id} · {rupees.format(order.total)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep order</AlertDialogCancel>
            <AlertDialogAction onClick={cancel}>Cancel order</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
