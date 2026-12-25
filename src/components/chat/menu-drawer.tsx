"use client";

import { sessionFetch } from "../../lib/session-fetch";
import { useEffect, useState } from "react";
import type { Dish, Restaurant, UnavailableDish } from "../../contracts/discovery";
import { Button } from "../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";

const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
type Menu = { restaurant: Restaurant; dishes: Dish[]; next_offset: number | null; total?: number; matching?: number; unavailable?: UnavailableDish[]; restrictions: string };

/**
 * Complete restaurant menu: every matching dish with progressive loading, then
 * every other dish with the reason it can't be ordered. Adding still goes through
 * the cart's MCP write, which re-checks all restrictions.
 */
export function MenuDrawer({ restaurantId, conversationId, swapping, disabled, onClose, onAdd, onSwap }: {
  restaurantId: string | null; conversationId: string | null; swapping: string | null; disabled: boolean;
  onClose: () => void; onAdd: (dish: Dish, restaurant: Restaurant) => void; onSwap: (dish: Dish) => void;
}) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showAll, setShowAll] = useState(true);

  async function load(offset: number) {
    if (!restaurantId) return;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ restaurant_id: restaurantId, offset: String(offset), ...(conversationId && { conversation_id: conversationId }) });
      const response = await sessionFetch(`/api/menu?${params}`, { cache: "no-store" });
      const result = await response.json() as { data?: Menu; error?: { message: string } };
      if (!response.ok || !result.data) throw new Error(result.error?.message ?? "Could not open this menu.");
      const page = result.data;
      setMenu((previous) => offset && previous ? { ...previous, dishes: [...previous.dishes, ...page.dishes], next_offset: page.next_offset } : page);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not open this menu.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!restaurantId) return;
    const timer = window.setTimeout(() => { setMenu(null); void load(0); }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restaurantId]);

  const unavailable = menu?.unavailable ?? [];
  return (
    <Sheet open={restaurantId !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{menu?.restaurant.name ?? "Menu"}</SheetTitle>
          <SheetDescription>
            {menu ? `${menu.total ?? menu.dishes.length} dishes · ${menu.matching ?? menu.dishes.length} fit ${menu.restrictions || "your profile"}` : "Loading the menu…"}
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-4 px-4 pb-6">
          {swapping && <p className="rounded-lg bg-secondary p-3 text-sm">Choosing a replacement. Swapping keeps your current quantity.</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {menu && !menu.restaurant.is_open && <p className="text-sm text-destructive">This restaurant is closed right now and can&apos;t take orders.</p>}
          {menu && (
            <section aria-label="Dishes you can order" className="space-y-2">
              <h3 className="font-semibold">You can order</h3>
              {!menu.dishes.length && <p className="text-sm text-muted-foreground">No dishes here fit your current restrictions.</p>}
              <ul className="space-y-2">
                {menu.dishes.map((dish) => (
                  <li key={dish.dish_id} className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
                    <div className="min-w-0 text-sm">
                      <p className="font-semibold">{dish.name}</p>
                      <p className="text-muted-foreground">{rupees.format(dish.price)} · spice {dish.spice_level}/5 · {dish.eta} min · {dish.allergens.length ? dish.allergens.join(", ") : "no allergens listed"}</p>
                    </div>
                    <Button className="h-10 shrink-0" disabled={disabled} onClick={() => swapping ? onSwap(dish) : onAdd(dish, menu.restaurant)}>
                      {swapping ? "Swap" : "Add"}
                    </Button>
                  </li>
                ))}
              </ul>
              {menu.next_offset !== null && <Button variant="outline" className="h-10" disabled={loading} onClick={() => void load(menu.next_offset!)}>Load more dishes</Button>}
            </section>
          )}
          {menu && unavailable.length > 0 && (
            <section aria-label="Dishes you can't order" className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold">Not available for you ({unavailable.length})</h3>
                <Button variant="ghost" className="h-9" onClick={() => setShowAll((value) => !value)}>{showAll ? "Hide" : "Show"}</Button>
              </div>
              {showAll && <ul className="space-y-2">
                {unavailable.map(({ dish, reason }) => (
                  <li key={dish.dish_id} className="rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground">
                    <p className="font-semibold text-foreground/70">{dish.name} · {rupees.format(dish.price)}</p>
                    <p>{reason}</p>
                  </li>
                ))}
              </ul>}
            </section>
          )}
          {loading && !menu && <p className="text-sm text-muted-foreground">Loading…</p>}
        </div>
      </SheetContent>
    </Sheet>
  );
}
