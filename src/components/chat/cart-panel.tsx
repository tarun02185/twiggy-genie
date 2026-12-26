"use client";

import { ArrowLeftRight, ArrowRight, Clock, Minus, Plus, RefreshCw, ShoppingBag, Trash2, TriangleAlert, X } from "lucide-react";
import { cn } from "cn";
import type { Cart } from "../../contracts/discovery";
import { displayDish } from "../../lib/dish-art";
import { rupees } from "../../lib/format";
import { DishArt } from "../brand/dish-art";
import { Button } from "../ui/button";

export type CartEdit = (dishId: string, name: string, action: "set" | "remove" | "swap", quantity?: number) => void;

/** Remaining or excess against the effective limit. The bar appears only for a known positive limit. */
function Budget({ cart }: { cart: Cart }) {
  const limit = cart.limit_inr;
  const eta = cart.eta !== null && <p className="inline-flex shrink-0 items-center gap-1.5 text-base"><Clock aria-hidden="true" className="size-5" />Est. {cart.eta} min</p>;
  if (limit === null) return eta ? <div className="mt-4 flex justify-end">{eta}</div> : null;
  const over = cart.total > limit;
  const text = over ? `${rupees.format(cart.total - limit)} over ${rupees.format(limit)}` : `${rupees.format(limit - cart.total)} left of ${rupees.format(limit)}`;
  return (
    <div className="mt-4 space-y-2.5">
      {limit > 0 && (
        <div aria-hidden="true" className="h-3 overflow-hidden rounded-full bg-stone">
          <div className={cn("h-full rounded-full", over ? "bg-danger" : "bg-primary")} style={{ width: `${Math.min(100, (cart.total / limit) * 100)}%` }} />
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className={cn("text-base tabular-nums", over && "font-semibold text-danger")}>
          {over && <TriangleAlert aria-hidden="true" className="mr-1 inline size-4 align-[-2px]" />}{text}
        </p>
        {eta}
      </div>
    </div>
  );
}

/**
 * The shared basket. Figures come only from server cart reads and edits; quantity and price
 * are never updated optimistically. Used once at a time: side panel on wide screens, sheet below.
 */
export function CartPanel({ cart, disabled, stale, edit, notice, replacing, onReview, reviewDisabled, onRefresh, onClose, className }: {
  cart: Cart | null; disabled: boolean; stale: boolean; notice: string; replacing: string | null; edit: CartEdit;
  onReview: () => void; reviewDisabled: boolean; onRefresh: () => void; onClose?: () => void; className?: string;
}) {
  return (
    <aside aria-labelledby="cart-heading" className={cn("@container/cart flex min-h-0 flex-col", className)}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="cart-heading" tabIndex={-1} className="flex items-center gap-3 font-display text-[2rem] leading-none sm:text-[2.25rem]">
            <ShoppingBag aria-hidden="true" className="size-8 shrink-0 stroke-[1.75]" />Your cart
          </h2>
          <p className="mt-2 text-base text-muted-foreground">Shared across chats</p>
        </div>
        {onClose && <Button variant="ghost" size="icon" aria-label="Close cart" onClick={onClose}><X aria-hidden="true" className="size-6" /></Button>}
      </div>
      <div className="mt-5 border-t border-border" />
      {cart === null ? (
        <div className="mt-5 space-y-4" aria-busy="true">
          <p className="text-base text-muted-foreground">Loading your cart…</p>
          <div className="flex gap-4"><div className="h-16 w-20 animate-pulse rounded-xl bg-stone" /><div className="flex-1 space-y-2"><div className="h-5 w-3/4 animate-pulse rounded bg-stone" /><div className="h-4 w-1/3 animate-pulse rounded bg-stone" /></div></div>
        </div>
      ) : (
        <>
          {!cart.items.length && (
            <div className="mt-5 rounded-2xl bg-ivory p-5 text-center">
              <p className="text-base font-semibold">Your cart is empty.</p>
              <p className="mt-1 text-sm text-muted-foreground">Ask Genie for ideas, then add a dish from the options.</p>
            </div>
          )}
          {cart.items.length > 0 && <ul aria-label="Cart items" className="divide-y divide-border">{cart.items.map((item) => {
            const { base, variant } = displayDish(item.name);
            const marked = replacing === item.dish_id;
            return (
              <li key={item.dish_id} aria-label={`${item.quantity} × ${item.name}`} className={cn("py-5", marked && "-mx-3 rounded-2xl bg-blush px-3 ring-2 ring-tomato-ink/50")}>
                <div className="flex items-start gap-4">
                  <DishArt name={item.name} size="thumb" className="h-[72px] w-[88px] shrink-0 rounded-xl" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-3">
                      <p className="font-display text-xl leading-6 break-words">{base}</p>
                      <p className="text-lg font-semibold tabular-nums">{rupees.format(item.subtotal)}</p>
                    </div>
                    <p className="mt-1 text-base text-muted-foreground">
                      {[variant, item.quantity > 1 ? `${rupees.format(item.unit_price)} each` : null].filter(Boolean).join(" · ") || "\u00a0"}
                    </p>
                  </div>
                </div>
                {marked && <p className="mt-3 text-sm font-semibold text-tomato-ink">Choosing a replacement… keeping {item.quantity} until a swap succeeds.</p>}
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center rounded-xl border border-input" role="group" aria-label={`${base} quantity`}>
                    <Button className="size-11 rounded-r-none" variant="ghost" size="icon" aria-label={`Decrease ${item.name} quantity`} disabled={disabled || item.quantity <= 1}
                      onClick={() => edit(item.dish_id, item.name, "set", item.quantity - 1)}><Minus aria-hidden="true" /></Button>
                    <span className="min-w-8 text-center text-lg font-semibold tabular-nums" aria-hidden="true">{item.quantity}</span>
                    <Button className="size-11 rounded-l-none" variant="ghost" size="icon" aria-label={`Increase ${item.name} quantity`} disabled={disabled || item.quantity >= 50}
                      onClick={() => edit(item.dish_id, item.name, "set", item.quantity + 1)}><Plus aria-hidden="true" /></Button>
                  </div>
                  <Button variant="ghost" className="px-3" disabled={disabled} onClick={() => edit(item.dish_id, item.name, "swap")}><ArrowLeftRight aria-hidden="true" />Swap</Button>
                  <span aria-hidden="true" className="h-7 w-px bg-border" />
                  <Button variant="ghost" className="px-3" disabled={disabled} onClick={() => edit(item.dish_id, item.name, "remove")}>
                    <Trash2 aria-hidden="true" /><span className="sr-only @[21rem]/cart:not-sr-only">Remove</span>
                  </Button>
                </div>
              </li>
            );
          })}</ul>}
          <div className="mt-1 border-t-2 border-dashed border-border pt-5">
            <p className="flex items-baseline justify-between gap-2 text-2xl font-semibold">
              <span>Total</span><span className="tabular-nums">{rupees.format(cart.total)}</span>
            </p>
            <Budget cart={cart} />
            {cart.blocked.length > 0 && (
              <ul className="mt-4 space-y-2 rounded-xl bg-danger-surface p-3 text-sm text-danger">
                {cart.blocked.map((reason, index) => <li key={index} className="flex gap-2"><TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{reason}</li>)}
              </ul>
            )}
          </div>
        </>
      )}
      <Button className="mt-6 w-full" size="lg" disabled={reviewDisabled} onClick={onReview}>Review order<ArrowRight aria-hidden="true" /></Button>
      <p className="mt-3 text-center text-sm text-muted-foreground">Simulated order · No payment</p>
      {stale && <Button variant="outline" className="mt-3" onClick={onRefresh}><RefreshCw aria-hidden="true" />Refresh cart</Button>}
      <p role="status" className="mt-2 text-sm text-muted-foreground">{stale ? "Cart figures may be out of date." : notice}</p>
    </aside>
  );
}
