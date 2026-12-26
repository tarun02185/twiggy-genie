"use client";

import { sessionFetch } from "../../lib/session-fetch";
import { ChevronDown, Clock, Leaf, Plus, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "cn";
import type { Dish, Restaurant, UnavailableDish } from "../../contracts/discovery";
import { displayDish } from "../../lib/dish-art";
import { rupees } from "../../lib/format";
import { medium, useMediaQuery } from "../../lib/use-media-query";
import { DishArt } from "../brand/dish-art";
import { Button } from "../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { allergenText } from "./offer-carousel";

type Menu = { restaurant: Restaurant; dishes: Dish[]; next_offset: number | null; total?: number; matching?: number; unavailable?: UnavailableDish[]; restrictions: string };

/**
 * Complete restaurant menu: every matching dish with progressive loading, then
 * every other dish with the reason it can't be ordered. Adding still goes through
 * the cart's MCP write, which re-checks all restrictions.
 */
export function MenuDrawer({ restaurantId, conversationId, swapping, disabled, notice, onClose, restoreFocus, onAdd, onSwap }: {
  restaurantId: string | null; conversationId: string | null; swapping: string | null; disabled: boolean;
  /** The latest cart edit outcome, shown inside the open sheet. */
  notice?: string;
  restoreFocus: () => void;
  onClose: () => void; onAdd: (dish: Dish, restaurant: Restaurant) => void; onSwap: (dish: Dish) => void;
}) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showAll, setShowAll] = useState(true);
  const side = useMediaQuery(medium, true) ? "right" : "bottom";

  const request = useRef<AbortController | null>(null);
  const load = useCallback(async (offset: number) => {
    if (!restaurantId) return;
    request.current?.abort();
    const { signal } = request.current = new AbortController();
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ restaurant_id: restaurantId, offset: String(offset), ...(conversationId && { conversation_id: conversationId }) });
      const response = await sessionFetch(`/api/menu?${params}`, { cache: "no-store", signal });
      const result = await response.json() as { data?: Menu; error?: { message: string } };
      if (signal.aborted) return;
      if (!response.ok || !result.data) throw new Error(result.error?.message ?? "Could not open this menu.");
      const page = result.data;
      setMenu((previous) => offset && previous ? { ...previous, dishes: [...previous.dishes, ...page.dishes], next_offset: page.next_offset } : page);
    } catch (failure) {
      if (!signal.aborted) setError(failure instanceof Error ? failure.message : "Could not open this menu.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [restaurantId, conversationId]);

  useEffect(() => {
    if (!restaurantId) return;
    const timer = window.setTimeout(() => { setMenu(null); void load(0); }, 0);
    return () => { window.clearTimeout(timer); request.current?.abort(); };
  }, [restaurantId, load]);

  const unavailable = menu?.unavailable ?? [];
  return (
    <Sheet open={restaurantId !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent side={side} onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}
        className={cn("gap-0 overflow-y-auto bg-ivory p-0", side === "right" ? "w-full sm:max-w-[460px]" : "pb-safe")}>
        {side === "bottom" && <div aria-hidden="true" className="mx-auto mt-3 h-1.5 w-12 shrink-0 rounded-full bg-border" />}
        <SheetHeader className="px-5 pt-5 pr-16 pb-3">
          <SheetTitle className="text-[2rem]">{menu?.restaurant.name ?? "Menu"}</SheetTitle>
          <SheetDescription className="text-base">
            {menu ? `${menu.total ?? menu.dishes.length} dishes · ${menu.matching ?? menu.dishes.length} fit ${menu.restrictions || "your profile"}` : error ? "Menu unavailable" : "Loading the menu…"}
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-4 px-5 pb-8">
          {swapping && <p className="rounded-xl bg-peach p-3 text-sm">Choosing a replacement. Swapping keeps your current quantity.</p>}
          <p role="status" className={cn("text-sm font-medium text-tomato-ink", !notice && "sr-only")}>{notice}</p>
          {error && <p role="alert" className="rounded-xl bg-danger-surface p-3 text-sm text-danger">{error} Close and reopen the menu to try again.</p>}
          {menu && !menu.restaurant.is_open && <p className="flex gap-2 rounded-xl bg-danger-surface p-3 text-sm text-danger"><TriangleAlert aria-hidden="true" className="size-4 shrink-0" />This restaurant is closed right now and can&apos;t take orders.</p>}
          {loading && !menu && (
            <ul aria-hidden="true" className="divide-y divide-border">
              {[0, 1, 2].map((row) => <li key={row} className="flex gap-4 py-4"><div className="h-24 w-28 animate-pulse rounded-xl bg-stone" /><div className="flex-1 space-y-2"><div className="h-5 w-2/3 animate-pulse rounded bg-stone" /><div className="h-4 w-1/2 animate-pulse rounded bg-stone" /></div></li>)}
            </ul>
          )}
          {menu && (
            <section aria-label="Dishes you can order" className="border-t border-border">
              <h3 className="sr-only">You can order</h3>
              {!menu.dishes.length && <p className="py-4 text-base text-muted-foreground">No dishes here fit your current restrictions.</p>}
              <ul className="divide-y divide-border">
                {menu.dishes.map((dish) => {
                  const { base, variant } = displayDish(dish.name);
                  return (
                    <li key={dish.dish_id} className="flex gap-3 py-4 sm:gap-4">
                      <DishArt name={dish.name} size="thumb" className="h-20 w-24 shrink-0 rounded-xl sm:h-24 sm:w-28" />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <div className="flex items-start justify-between gap-3">
                          <p className="min-w-0 font-display text-xl leading-6 break-words">{base}</p>
                          <p className="text-lg font-semibold tabular-nums">{rupees.format(dish.price)}</p>
                        </div>
                        {variant && <p className="mt-0.5 text-[15px] text-muted-foreground">{variant}</p>}
                        <div className="mt-1 flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
                          <div className="min-w-0 space-y-0.5 text-sm">
                            <p className="flex items-center gap-1.5 whitespace-nowrap"><Clock aria-hidden="true" className="size-4 shrink-0" />{dish.eta} min · Spice {dish.spice_level}/5</p>
                            <p className="flex items-center gap-1.5">{dish.allergens.length ? <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning" /> : <Leaf aria-hidden="true" className="size-4 shrink-0 text-success" />}{allergenText(dish.allergens)}</p>
                          </div>
                          <Button variant={swapping ? "default" : "outline"} className="ml-auto shrink-0 px-3.5" disabled={disabled} onClick={() => swapping ? onSwap(dish) : onAdd(dish, menu.restaurant)}>
                            {swapping ? "Swap" : <><Plus aria-hidden="true" />Add<span className="sr-only"> to cart</span></>}
                          </Button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {menu.next_offset !== null && <Button variant="outline" className="mt-2 w-full" disabled={loading} onClick={() => void load(menu.next_offset!)}>{loading ? "Loading…" : "Load more dishes"}</Button>}
            </section>
          )}
          {menu && unavailable.length > 0 && (
            <section aria-label="Dishes you can't order" className="space-y-2">
              <h3>
                <button type="button" aria-expanded={showAll} onClick={() => setShowAll((value) => !value)}
                  className="flex min-h-12 w-full items-center gap-3 rounded-xl bg-peach px-4 text-left text-lg font-semibold">
                  <ChevronDown aria-hidden="true" className={cn("size-5 transition-transform", !showAll && "-rotate-90")} />
                  Not available for you ({unavailable.length})
                </button>
              </h3>
              {showAll && <ul className="divide-y divide-border">
                {unavailable.map(({ dish, reason }) => (
                  <li key={dish.dish_id} className="flex gap-4 py-3">
                    <DishArt name={dish.name} size="thumb" className="h-20 w-24 shrink-0 rounded-xl opacity-70 grayscale-[35%]" />
                    <div className="min-w-0 flex-1">
                      <p className="flex items-start justify-between gap-3"><span className="font-display text-lg leading-6 text-foreground/75">{dish.name}</span><span className="tabular-nums text-muted-foreground">{rupees.format(dish.price)}</span></p>
                      <p className="mt-1 flex gap-1.5 text-sm text-muted-foreground"><TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-danger" />{reason}</p>
                    </div>
                  </li>
                ))}
              </ul>}
            </section>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
