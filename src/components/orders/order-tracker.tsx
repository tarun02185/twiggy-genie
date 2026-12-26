"use client";

import { sessionFetch } from "../../lib/session-fetch";
import { Check, Clock, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Order } from "../../contracts/checkout";
import { deliverySteps, type OrderAction } from "../../contracts/orders";
import { advances, isTerminal, readOrderStream, type LiveStatus, type StreamOutcome } from "../../lib/order-stream";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { cn } from "cn";
import type { ReactNode } from "react";
import { displayDish } from "../../lib/dish-art";
import { rupees } from "../../lib/format";
import { DishArt, Illustration } from "../brand/dish-art";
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
export function OrderTracker({ initial, live = false, compact = false, action }: {
  initial: Order; live?: boolean; compact?: boolean;
  /** Compact receipts: the single link to the full tracker. */
  action?: ReactNode;
}) {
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
  const verified = <>{mounted ? `Last verified ${clock.format(verifiedAt)}` : "Verified on load"}{stale ? " · may be out of date" : live && !terminal ? " · live" : ""}</>;
  const items = (
    <ul aria-label="Ordered items" className="space-y-3">{order.items.map((line) => {
      const { base, variant } = displayDish(line.name);
      return (
        <li className="flex items-start gap-3" key={line.dish_id}>
          <DishArt name={line.name} size="thumb" className="h-12 w-14 shrink-0 rounded-lg sm:h-14 sm:w-16" />
          <span className="min-w-0 flex-1 break-words"><span className="block text-lg font-semibold leading-6">{line.quantity} × {base}</span>
            {variant && <span className="block text-base text-muted-foreground">{variant}</span>}</span>
          <span className="text-lg font-semibold tabular-nums">{rupees.format(line.subtotal)}</span>
        </li>
      );
    })}</ul>
  );
  const totalRow = <p className="flex items-baseline justify-between gap-2 border-t border-border pt-3 text-xl font-semibold"><span>Total</span><span className="tabular-nums">{rupees.format(order.total)}</span></p>;
  const cancelling = (
    <>
      {remaining !== null && remaining > 0 && <span className="text-sm text-muted-foreground tabular-nums">Cancellation closes in {remaining}s</span>}
      {notice && <p role="status" className="w-full text-sm text-danger">{notice}</p>}
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this order?</AlertDialogTitle>
            <AlertDialogDescription>Order {order.order_id} · {rupees.format(order.total)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep order</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={cancel}>Cancel order</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  if (compact) {
    return (
      <div className="space-y-4" data-order-id={order.order_id}>
        <div className="flex items-center justify-between gap-4 border-b border-border pb-4">
          <h3 className="font-display text-[2.25rem] leading-[1.02] sm:text-[2.6rem]">{order.status === "CANCELLED" ? "Order cancelled" : "Order placed"}</h3>
          <Illustration name="tiffin" className="w-24 shrink-0 sm:w-32" />
        </div>
        {items}
        {totalRow}
        <p className="flex items-center gap-2 text-base"><Clock aria-hidden="true" className="size-5" />Est. {order.eta} min <span className="text-muted-foreground">quoted ETA</span></p>
        <div className={cn("rounded-2xl px-4 py-3", order.status === "CANCELLED" ? "bg-stone" : order.status === "DELIVERED" ? "bg-success-surface" : "bg-blush")}>
          <p className="text-lg font-semibold text-tomato-ink">
            {live && !terminal && !stale && <span aria-hidden="true">Live <span className="px-0.5">•</span> </span>}<span role="status">{label}</span>
          </p>
          <p className="text-sm text-muted-foreground">Simulated delivery timeline · {order.eta} min quoted ETA</p>
          {step >= 0 && (
            <ol className="mt-3 flex items-center" aria-label="Accelerated delivery timeline">
              {deliverySteps.map((stage, index) => (
                <li key={stage.status} aria-current={index === step ? "step" : undefined} className="flex flex-1 items-center last:flex-none">
                  <span className={cn("block size-3.5 shrink-0 rounded-full border-2", index <= step ? "border-primary bg-primary" : "border-input bg-card")} />
                  <span className="sr-only">{stage.label} · {stage.seconds}s{index <= step ? " · reached" : ""}</span>
                  {index < deliverySteps.length - 1 && <span aria-hidden="true" className={cn("mx-1 h-0.5 flex-1", index < step ? "bg-primary" : "border-t-2 border-dashed border-input")} />}
                </li>
              ))}
            </ol>
          )}
        </div>
        <p className="text-sm text-muted-foreground" data-testid="order-verified">{verified}</p>
        {action}
        <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
          <Button variant="ghost" disabled={busy} onClick={refresh}>Refresh status</Button>
          {canCancel && <><span aria-hidden="true" className="h-6 w-px bg-border" /><Button variant="ghost" className="text-danger hover:bg-danger-surface" disabled={busy} onClick={() => setConfirm(true)}>Cancel order</Button></>}
          {cancelling}
        </div>
      </div>
    );
  }

  return (
    <div className="mt-5 space-y-6" data-order-id={order.order_id}>
      <div className="relative h-44 overflow-hidden rounded-2xl bg-butter sm:h-52">
        <div aria-hidden="true" className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_60%,rgba(255,255,255,0.6),transparent_70%)]" />
        <Illustration name="pot" eager className="absolute top-1/2 left-1/2 h-[92%] w-auto -translate-x-1/2 -translate-y-1/2" />
      </div>
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="font-display text-[2.5rem] leading-none sm:text-[3rem]">{label}</p>
          {live && !terminal && !stale && <span className="inline-flex min-h-8 items-center rounded-full bg-success-surface px-3 text-base font-semibold text-success">Live</span>}
        </div>
        <p className="mt-2 flex items-center gap-2 text-lg"><Clock aria-hidden="true" className="size-5" />Quoted ETA {order.eta} min</p>
      </div>
      <section className="border-t border-border pt-5" aria-labelledby="timeline-heading">
        <h2 id="timeline-heading" className="text-xl font-semibold">Simulated delivery timeline</h2>
        <p className="text-sm text-muted-foreground">Accelerated for the demo, in seconds after placing. The quoted ETA above is in minutes.</p>
        {step >= 0 ? (
          <ol className="mt-4" aria-label="Accelerated delivery timeline">
            {deliverySteps.map((stage, index) => {
              const done = index < step;
              const current = index === step;
              return (
                <li key={stage.status} aria-current={current ? "step" : undefined} className="relative flex items-center gap-4 pb-5 last:pb-0">
                  {index < deliverySteps.length - 1 && <span aria-hidden="true" className={cn("absolute top-7 left-[13px] h-[calc(100%-1.75rem+0.25rem)] w-0.5", index < step ? "bg-success" : "border-l-2 border-dotted border-input")} />}
                  <span aria-hidden="true" className={cn("relative z-10 grid size-7 shrink-0 place-items-center rounded-full",
                    done || (current && terminal) ? "bg-success text-white" : current ? "bg-tomato ring-4 ring-tomato/20" : "border-2 border-input bg-card")}>
                    {(done || (current && terminal)) && <Check className="size-4 stroke-[3]" />}
                  </span>
                  <span className={cn("flex-1 text-lg", current ? "font-semibold" : index > step ? "text-muted-foreground" : "")}>{stage.label}</span>
                  <span className={cn("text-base tabular-nums", current ? "font-semibold" : "text-muted-foreground")}>{stage.seconds}s</span>
                </li>
              );
            })}
          </ol>
        ) : <p className="mt-3 rounded-xl bg-stone px-4 py-3">This order was cancelled. No delivery will be made.</p>}
      </section>
      <div className="flex flex-wrap items-center justify-between gap-3 border-y border-border py-3">
        <p className="text-base text-muted-foreground" data-testid="order-verified">{verified}</p>
        <Button variant="link" className="h-auto min-h-11 px-0" disabled={busy} onClick={refresh}><RefreshCw aria-hidden="true" />Refresh status</Button>
      </div>
      <div className="space-y-3 rounded-2xl border border-border bg-card p-5">
        {items}
        {totalRow}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {canCancel && <Button variant="destructive" size="lg" disabled={busy} onClick={() => setConfirm(true)}>Cancel order</Button>}
        {cancelling}
      </div>
    </div>
  );
}
