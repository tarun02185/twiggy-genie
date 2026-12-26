"use client";

import { sessionFetch } from "../../lib/session-fetch";
import { CircleCheck, Clock, Leaf, Link2, MapPin, RefreshCw, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { cn } from "cn";
import { mergeRestrictions } from "../../commerce/policy";
import type { Review } from "../../contracts/checkout";
import type { Allergen, Diet } from "../../contracts/identity";
import { displayDish } from "../../lib/dish-art";
import { rupees } from "../../lib/format";
import { DishArt } from "../brand/dish-art";
import { Button } from "../ui/button";

const dietNames: Record<Diet, string> = { jain: "Jain", veg: "Vegetarian", eggetarian: "Eggetarian", nonveg: "Non-vegetarian" };
const allergenNames: Record<Allergen, string> = { peanut: "peanuts", tree_nut: "tree nuts", dairy: "dairy", egg: "egg", gluten: "gluten", soy: "soy", shellfish: "shellfish" };

/**
 * The frozen order, destination, restrictions, estimate, simulation notice, countdown and an
 * amount-labelled decision together. Inline in Genie (with Edit cart) and on /review/:id for
 * personal MCP requests. The countdown is advisory; the server decides each stage.
 */
export function ReviewCard({ id, onClose, onPlaced, onStage, focusOnOpen = false, onFocused, onFresh, disabled, onDeciding }: {
  id: string; onClose?: () => void; onPlaced?: (id: string) => void;
  disabled?: boolean;
  onDeciding?: (busy: boolean) => void;
  onStage?: (stage: { id: string; stage: number } | null) => void;
  /** Move focus to the review heading once it loads (the review was opened by an action). */
  focusOnOpen?: boolean;
  onFocused?: () => void;
  /** Request a fresh preview through the existing cart path after a stale or expired Genie review. */
  onFresh?: () => void;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const lock = useRef(false);
  const stageHeading = useRef<HTMLHeadingElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (review?.approved === 1 && review.required === 2 && review.status === "open") stageHeading.current?.focus();
  }, [review?.approved, review?.required, review?.status]);
  const opened = useRef(false);
  useEffect(() => {
    if (!review || !focusOnOpen || opened.current) return;
    opened.current = true;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    onFocused?.();
  }, [focusOnOpen, onFocused, review]);
  const placedCallback = useRef(onPlaced);
  useEffect(() => { placedCallback.current = onPlaced; }, [onPlaced]);
  useEffect(() => {
    onStage?.(!notice && review?.source === "genie" && review.status === "open" && review.approved < review.required
      && Date.parse(review.expires_at) > Date.now() ? { id, stage: review.approved + 1 } : null);
    return () => onStage?.(null);
  }, [id, review, notice, onStage]);
  const base = `/api/reviews/${id}`;

  const refresh = useCallback(async () => {
    try {
      const response = await sessionFetch(base, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const current = await response.json() as Review;
      setReview(current);
      setNotice("");
      if (current.order_id) placedCallback.current?.(current.order_id);
    } catch {
      setNotice("This review is unavailable. Check that you are signed in to the requesting account.");
    }
  }, [base]);

  useEffect(() => {
    const first = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(first);
  }, [refresh]);

  useEffect(() => {
    if (review?.status !== "open") return;
    const timer = window.setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time >= Date.parse(review.expires_at)) {
        window.clearInterval(timer);
        onStage?.(null);
      }
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [review, onStage]);

  async function decide(decision: "approve" | "deny") {
    if (!review || lock.current || disabled || notice) return;
    lock.current = true;
    onDeciding?.(true);
    setBusy(true);
    setNotice("");
    try {
      const stage = review.approved + 1;
      const send = (action: string, data: object) => sessionFetch(`${base}/${action}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
      });
      const challenge = await send("challenge", { stage });
      const issued = await challenge.json();
      if (!challenge.ok) throw new Error(issued.error?.message ?? "This approval is unavailable.");
      const response = await send("decision", { stage, stage_nonce: issued.stage_nonce, decision });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? "Could not verify your decision.");
      setReview({ ...review, status: result.status, approved: result.approved, order_id: result.order_id ?? null });
      if (result.order_id) placedCallback.current?.(result.order_id);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not verify your decision.");
      await refresh();
    } finally {
      lock.current = false;
      onDeciding?.(false);
      setBusy(false);
    }
  }

  const inline = Boolean(onClose);
  if (!review) {
    return (
      <section aria-label="Order review" className="rounded-2xl border border-border bg-card p-5">
        <p className="text-base" role="status">{notice || "Loading order review…"}</p>
        {notice && <Button variant="outline" onClick={refresh}>Check again</Button>}
        {!notice && <div aria-hidden="true" className="mt-4 space-y-3"><div className="h-8 w-48 animate-pulse rounded-lg bg-stone" /><div className="h-20 animate-pulse rounded-xl bg-stone" /><div className="h-12 animate-pulse rounded-xl bg-stone" /></div>}
      </section>
    );
  }
  const { snapshot, approved, required } = review;
  const seconds = Math.max(0, Math.ceil((Date.parse(review.expires_at) - now) / 1_000));
  const expired = review.status === "expired" || (review.status === "open" && seconds === 0);
  const active = !notice && review.status === "open" && !expired && approved < required;
  const total = rupees.format(snapshot.cart.total);
  const countdown = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} left`;
  const diet = mergeRestrictions({ diet: snapshot.restrictions.diet }, { diet: snapshot.hard.diet }).diet ?? snapshot.restrictions.diet;
  const avoid = [...new Set([...snapshot.restrictions.allergens, ...(snapshot.hard.avoid ?? [])])];
  const uncertain = Boolean(notice) || (review.status === "open" && !expired && approved === required);
  const requester = review.label ?? "your personal MCP connection";
  return (
    <section aria-label="Order review" className={cn("rounded-2xl border border-border bg-card", inline ? "p-5 sm:p-6" : "p-5 sm:p-7")}>
      {inline && (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 ref={heading} tabIndex={-1} className="font-display text-[2rem] leading-tight outline-none">Review order</h2>
            <p className="mt-1 text-base text-muted-foreground">Simulated order · No payment</p>
          </div>
          {active && <p className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-input px-3 text-base font-semibold tabular-nums"><Clock aria-hidden="true" className="size-5" />{countdown}</p>}
        </div>
      )}
      {!inline && review.source === "personal" && (
        <p className="flex items-center gap-2 text-base"><Link2 aria-hidden="true" className="size-5 shrink-0" /><span>Requested by {requester}</span></p>
      )}
      {active && required === 2 && (
        <div className="mt-4 flex items-center justify-between gap-4 rounded-2xl bg-peach px-4 py-3">
          <div className="min-w-0">
            <h3 tabIndex={-1} ref={stageHeading} className="text-lg font-semibold text-tomato-ink outline-none">Approval {approved + 1} of 2 · {total}</h3>
            <p className="text-base">{approved > 0 ? "No order placed yet." : "Orders above ₹2,000 need two approvals."}</p>
          </div>
          {!inline && <p className="inline-flex shrink-0 items-center gap-2 border-l border-tomato-ink/25 pl-4 text-base font-semibold tabular-nums"><Clock aria-hidden="true" className="size-5" />{countdown}</p>}
        </div>
      )}
      {!inline && active && required === 1 && <p className="mt-3 inline-flex items-center gap-2 text-base font-semibold tabular-nums"><Clock aria-hidden="true" className="size-5" />{countdown}</p>}
      <div className="mt-5 border-t border-border pt-4">
        <h3 className="font-display text-2xl leading-tight">{snapshot.restaurant.name}</h3>
        <ul className="mt-3 space-y-3" aria-label="Order items">{snapshot.cart.items.map((line) => {
          const { base, variant } = displayDish(line.name);
          return (
            <li key={line.dish_id} className={cn("flex items-center gap-3 sm:gap-4",
              line.quantity > 1 && "max-sm:grid max-sm:grid-cols-[auto_1fr] max-sm:gap-y-1")}>
              <DishArt name={line.name} size="thumb" className="row-span-2 h-16 w-[76px] shrink-0 rounded-xl min-[390px]:h-20 min-[390px]:w-24 sm:h-24 sm:w-32" />
              <div className="min-w-0 flex-1">
                <p className="text-lg font-semibold leading-6 break-words">{line.quantity} × {base}</p>
                <p className="text-base text-muted-foreground">{[variant, line.quantity > 1 ? `${rupees.format(line.unit_price)} each` : null].filter(Boolean).join(" · ")}</p>
              </div>
              <p className="text-lg font-semibold tabular-nums">{rupees.format(line.subtotal)}</p>
            </li>
          );
        })}</ul>
      </div>
      <ul className="mt-4 space-y-2 border-t border-border pt-4 text-base">
        <li className="flex gap-3"><MapPin aria-hidden="true" className="mt-0.5 size-5 shrink-0" /><span className="select-text">{[snapshot.destination.address, snapshot.destination.city].filter(Boolean).join(", ")}</span></li>
        <li className="flex gap-3"><Clock aria-hidden="true" className="mt-0.5 size-5 shrink-0" />Est. {snapshot.cart.eta} min</li>
        <li className="flex gap-3"><Leaf aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" />{dietNames[diet]} · {avoid.length ? "No " + avoid.map((allergen) => allergenNames[allergen]).join(", no ") : "No exclusions"}</li>
      </ul>
      <div className="mt-4 border-t-2 border-dashed border-border pt-4">
        <p className="flex items-baseline justify-between gap-2 text-2xl font-semibold"><span>Total</span><span className="tabular-nums">{total}</span></p>
        {!inline && <p className="mt-1 text-base text-muted-foreground">Simulated order · No payment</p>}
      </div>
      <div className="mt-4 space-y-2">
        {review.status === "consumed" && <p role="status" className="flex items-center gap-2 rounded-xl bg-success-surface px-4 py-3 text-success"><CircleCheck aria-hidden="true" className="size-5 shrink-0" /><span>Order placed. {review.order_id && <Link href={`/orders/${review.order_id}`} className="font-semibold underline decoration-2 underline-offset-4">View receipt</Link>}</span></p>}
        {review.status === "denied" && <p role="status" className="rounded-xl bg-stone px-4 py-3">Order declined. Your cart is still available.</p>}
        {review.status === "stale" && <p role="status" className="flex gap-2 rounded-xl bg-warning-surface px-4 py-3 text-warning"><TriangleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0" />This review changed. Request a fresh review.</p>}
        {expired && <p role="status" className="flex gap-2 rounded-xl bg-warning-surface px-4 py-3 text-warning"><TriangleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0" />This review expired. Request a fresh review.</p>}
        {review.status === "open" && !expired && approved === required && <p role="status" className="rounded-xl bg-stone px-4 py-3">
          {review.source === "personal" ? `Approved. Return to the MCP client to place this order.` : "Checking your approved order."}
        </p>}
        {notice && <p role="status" className="rounded-xl bg-danger-surface px-4 py-3 text-sm text-danger">{notice}</p>}
      </div>
      <div className="mt-4 space-y-3">
        {active && (
          <Button key={approved} className="w-full text-lg" size="lg" disabled={busy || disabled}
            onKeyDown={(event) => { if (event.repeat) event.preventDefault(); }}
            onClick={(event) => { if (event.detail < 2) void decide("approve"); }}>
            {approved > 0 ? "Confirm again" : "Approve"} {total}
          </Button>
        )}
        <div className="flex flex-wrap gap-3">
          {active && <Button className="min-w-32 flex-1" size="lg" variant="outline" disabled={busy || disabled} onClick={() => void decide("deny")}>Decline</Button>}
          {onClose && review.status !== "consumed" && <Button className="min-w-32 flex-1" size="lg" variant="outline" disabled={busy || disabled} onClick={onClose}>Edit cart</Button>}
          {uncertain && <Button className="min-w-32 flex-1" size="lg" variant={notice ? "default" : "outline"} onClick={refresh}><RefreshCw aria-hidden="true" />Check again</Button>}
          {uncertain && review.source === "genie" && <Link href="/orders" className="inline-flex min-h-12 min-w-32 flex-1 items-center justify-center rounded-xl border border-input px-5 font-semibold hover:bg-stone">Orders</Link>}
          {(review.status === "stale" || expired) && onFresh && <Button className="min-w-32 flex-1" size="lg" onClick={onFresh}>Review again</Button>}
        </div>
      </div>
      {!inline && review.source === "personal" && active && (
        <p className="mt-5 text-center text-base text-muted-foreground">Return to {requester} after approval to finish placing the order.</p>
      )}
    </section>
  );
}
