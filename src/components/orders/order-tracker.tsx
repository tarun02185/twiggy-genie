"use client";

import { sessionFetch } from "../../lib/session-fetch";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Order } from "../../contracts/checkout";
import { deliverySteps, type OrderAction } from "../../contracts/orders";
import { advances, isTerminal, readOrderStream, type LiveStatus, type StreamOutcome } from "../../lib/order-stream";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { Button } from "../ui/button";

const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const clock = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", second: "2-digit" });
type Response = { data?: Order; error?: { code: string; message: string } };
const CANCEL_WINDOW_MS = 45_000;
const MAX_FAILURES = 4;

const onVisibility = (notify: () => void) => {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
};
const never = () => () => {};
const useVisible = () => useSyncExternalStore(onVisibility, () => document.visibilityState === "visible", () => true);
/** False while hydrating, so the local verification time is only rendered in the browser. */
const useMounted = () => useSyncExternalStore(never, () => true, () => false);

/**
 * The single receipt card for one order, used on the order page and in chat.
 * With live tracking on it follows the A10 stream; otherwise it keeps manual
 * refresh and bounded visible-page polling. Cancellation always goes through the
 * confirmed server action, which rechecks eligibility under the order lock.
 */
export function OrderTracker({ initial, live = false, compact = false }: { initial: Order; live?: boolean; compact?: boolean }) {
  const [order, setOrder] = useState(initial);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [verifiedAt, setVerifiedAt] = useState(() => Date.now());
  const [stale, setStale] = useState(false);
  const [offset, setOffset] = useState<number | null>(null);
  const [tick, setTick] = useState(() => Date.now());
  const lock = useRef(false);
  const lastEvent = useRef<string | null>(null);
  const visible = useVisible();
  const mounted = useMounted();
  const endpoint = `/api/orders/${initial.order_id}/action`;
  const terminal = isTerminal(order.status);

  const accept = useCallback((next: Pick<Order, "status" | "cancellable">) => {
    setOrder((current) => advances(current.status, next.status) || (current.status === next.status && current.cancellable !== next.cancellable)
      ? { ...current, status: next.status, cancellable: next.cancellable } : current);
    setVerifiedAt(Date.now());
    setStale(false);
  }, []);

  const request = useCallback(async (action: OrderAction) => {
    const response = await sessionFetch(endpoint, {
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
      accept(await request({ action: "track" }));
      setNotice("");
    } catch {
      setStale(true);
      setNotice("Showing the last known status. Refresh to check for an update.");
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }, [accept, request]);

  // Manual tracking (streaming off): bounded polling while the page is visible.
  useEffect(() => {
    if (live || terminal || confirm) return;
    let checks = 0;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && ++checks <= 16) void refresh();
      if (checks >= 16) window.clearInterval(timer);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [confirm, live, refresh, terminal]);

  // Live tracking: one bounded stream at a time while visible and not terminal.
  useEffect(() => {
    if (!live || terminal || !visible) return;
    const abort = new AbortController();
    const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
    async function followOrder() {
      let failures = 0;
      while (!abort.signal.aborted) {
        let outcome: StreamOutcome;
        try {
          const response = await sessionFetch(`/api/orders/${initial.order_id}/events`, {
            headers: lastEvent.current ? { "Last-Event-ID": lastEvent.current } : {}, signal: abort.signal, cache: "no-store",
          });
          outcome = [401, 403, 404].includes(response.status) ? "denied" : !response.ok ? "broken" : await readOrderStream(response, (event) => {
            if (event.name === "end" || event.data.order_id !== initial.order_id) return;
            if (event.name === "status") {
              const data: LiveStatus = event.data;
              if (event.id === lastEvent.current) return;
              lastEvent.current = event.id;
              setOffset(Date.parse(data.checked_at) - Date.now());
              accept(data);
            } else {
              setOffset(Date.parse(event.data.checked_at) - Date.now());
              setVerifiedAt(Date.now());
              setStale(false);
            }
          });
        } catch {
          if (abort.signal.aborted) return;
          outcome = "broken";
        }
        if (abort.signal.aborted || outcome === "terminal") return;
        if (outcome === "denied") {
          setStale(true);
          setNotice("Live updates stopped. Sign in again or refresh to check the status.");
          return;
        }
        if (outcome === "window") { failures = 0; continue; }
        setStale(true);
        if (++failures > MAX_FAILURES) return;
        await wait(Math.min(1_000 * 2 ** failures, 15_000));
      }
    }
    // An immediately discarded mount must not open a second HTTP stream.
    const start = window.setTimeout(() => void followOrder(), 0);
    return () => { window.clearTimeout(start); abort.abort(); };
  }, [accept, initial.order_id, live, terminal, visible]);

  // The countdown follows the server clock; it can only disable the Cancel button.
  const closesAt = Date.parse(order.placed_at) + CANCEL_WINDOW_MS;
  const counting = live && offset !== null && order.cancellable && !terminal;
  useEffect(() => {
    if (!counting) return;
    const timer = window.setInterval(() => setTick(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [counting]);
  const remaining = counting ? Math.max(0, Math.ceil((closesAt - (tick + (offset ?? 0))) / 1_000)) : null;
  const canCancel = order.cancellable && remaining !== 0;

  async function cancel() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice("");
    try {
      accept(await request({ action: "cancel", confirmed: true }));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not cancel this order.");
      try { accept(await request({ action: "track" })); } catch { /* The last known state remains visible. */ }
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }

  const step = deliverySteps.findIndex((stage) => stage.status === order.status);
  const label = deliverySteps[step]?.label ?? "Cancelled";
  return (
    <div className={compact ? "space-y-3" : "mt-4 space-y-4"} data-order-id={order.order_id}>
      <p className="text-sm text-muted-foreground">Simulated delivery timeline · {order.eta} min quoted ETA</p>
      <p role="status" className="text-lg font-semibold">{label}</p>
      <p className="text-xs text-muted-foreground" data-testid="order-verified">
        {mounted ? `Last verified ${clock.format(verifiedAt)}` : "Verified on load"}{stale ? " · may be out of date" : live && !terminal ? " · live" : ""}
      </p>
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
        {canCancel && <Button className="min-h-11" variant="destructive" disabled={busy} onClick={() => setConfirm(true)}>Cancel order</Button>}
        {remaining !== null && remaining > 0 && <span className="text-sm text-muted-foreground">Cancellation closes in {remaining}s</span>}
        {!compact && <Link href="/orders" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">Order history</Link>}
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
