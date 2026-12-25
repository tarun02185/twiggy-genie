"use client";

import { sessionFetch } from "../../lib/session-fetch";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { mergeRestrictions } from "../../commerce/policy";
import type { Review } from "../../contracts/checkout";
import { Button } from "../ui/button";

const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

export function ReviewCard({ id, onClose, onPlaced, onStage }: {
  id: string; onClose?: () => void; onPlaced?: (id: string) => void;
  onStage?: (stage: { id: string; stage: number } | null) => void;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const lock = useRef(false);
  const stageHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (review?.approved === 1 && review.required === 2 && review.status === "open") stageHeading.current?.focus();
  }, [review?.approved, review?.required, review?.status]);
  const placedCallback = useRef(onPlaced);
  useEffect(() => { placedCallback.current = onPlaced; }, [onPlaced]);
  useEffect(() => {
    onStage?.(review?.source === "genie" && review.status === "open" && review.approved < review.required
      && Date.parse(review.expires_at) > Date.now() ? { id, stage: review.approved + 1 } : null);
    return () => onStage?.(null);
  }, [id, review, onStage]);
  const base = `/api/reviews/${id}`;

  const refresh = useCallback(async () => {
    try {
      const response = await sessionFetch(base, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const current = await response.json() as Review;
      setReview(current);
      if (current.status !== "open") setNotice("");
      if (current.order_id) placedCallback.current?.(current.order_id);
    } catch {
      setNotice("This review is unavailable. Check that you are signed in to the requesting account.");
    }
  }, [base]);

  useEffect(() => {
    const first = window.setTimeout(() => void refresh(), 0);
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, [refresh]);

  async function decide(decision: "approve" | "deny") {
    if (!review || lock.current) return;
    lock.current = true;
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
      setBusy(false);
    }
  }

  if (!review) return <p className="mt-3 text-sm" role="status">{notice || "Loading order review…"}</p>;
  const { snapshot, approved, required } = review;
  const seconds = Math.max(0, Math.ceil((Date.parse(review.expires_at) - now) / 1_000));
  const expired = review.status === "expired" || (review.status === "open" && seconds === 0);
  const active = review.status === "open" && !expired && approved < required;
  const total = rupees.format(snapshot.cart.total);
  return (
    <section aria-label="Order review" className="mt-4 space-y-3 rounded-2xl border border-border bg-card p-4">
      <h2 className="text-lg font-bold">{snapshot.restaurant.name}</h2>
      <p className="text-sm text-muted-foreground">Simulated order · No payment</p>
      {review.source === "personal" && <p className="text-sm">Requested by {review.label ?? "your personal MCP connection"}</p>}
      <ul className="space-y-1" aria-label="Order items">{snapshot.cart.items.map((line) => (
        <li key={line.dish_id} className="flex justify-between gap-2"><span>{line.quantity} × {line.name}</span><span>{rupees.format(line.subtotal)}</span></li>
      ))}</ul>
      <p className="flex justify-between gap-2 border-t border-border pt-2 font-bold"><span>Total</span><span>{total}</span></p>
      <p className="text-sm">{snapshot.destination.address}, {snapshot.destination.city} · {snapshot.cart.eta} min estimated</p>
      <p className="text-sm text-muted-foreground">Diet {mergeRestrictions({ diet: snapshot.restrictions.diet }, { diet: snapshot.hard.diet }).diet}
        {([...snapshot.restrictions.allergens, ...(snapshot.hard.avoid ?? [])].length > 0)
          && ` · Avoid ${[...new Set([...snapshot.restrictions.allergens, ...(snapshot.hard.avoid ?? [])])].join(", ")}`}</p>
      {active && <p className="text-sm text-muted-foreground">Expires in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</p>}
      {review.status === "consumed" && <p role="status">Order placed. {review.order_id && <Link href={`/orders/${review.order_id}`} className="font-semibold text-primary underline">View receipt</Link>}</p>}
      {review.status === "denied" && <p role="status">Order declined. Your cart is still available.</p>}
      {review.status === "stale" && <p role="status">This review changed. Request a fresh review.</p>}
      {expired && <p role="status">This review expired. Request a fresh review.</p>}
      {review.status === "open" && !expired && approved === required && <p role="status">
        {review.source === "personal" ? "Approved. Return to the MCP client to place this order." : "Checking your approved order."}
      </p>}
      {active && required === 2 && (
        <h3 tabIndex={-1} ref={stageHeading} className="text-sm font-semibold">Approval {approved + 1} of 2 · {total}</h3>
      )}
      {notice && <p role="status" className="text-sm text-destructive">{notice}</p>}
      <div className="flex flex-wrap gap-2">
        {onClose && <Button className="min-h-11" variant="outline" onClick={onClose}>Edit cart</Button>}
        {active && <>
          <Button className="min-h-11" variant="outline" disabled={busy} onClick={() => void decide("deny")}>Decline</Button>
          <Button key={approved} className="min-h-11" disabled={busy}
            onKeyDown={(event) => { if (event.repeat) event.preventDefault(); }}
            onClick={(event) => { if (event.detail < 2) void decide("approve"); }}>
            {approved > 0 ? "Confirm again" : "Approve"} {total}
          </Button>
        </>}
        {(notice || (review.status === "open" && approved === required)) && <Button className="min-h-11" variant="outline" onClick={refresh}>Check again</Button>}
      </div>
    </section>
  );
}
