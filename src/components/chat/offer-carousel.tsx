"use client";

import { Check, ChevronLeft, ChevronRight, Clock, Leaf, Plus, Star, TriangleAlert, UtensilsCrossed } from "lucide-react";
import { useCallback, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { ChatResult } from "../../contracts/chat";
import type { Offer } from "../../contracts/discovery";
import type { Allergen } from "../../contracts/identity";
import { displayDish } from "../../lib/dish-art";
import { rupees } from "../../lib/format";
import { DishArt } from "../brand/dish-art";
import { Button } from "../ui/button";

export type OfferActions = {
  add: (offer: Offer) => void;
  swap: (offer: Offer) => void;
  menu: (offer: Offer) => void;
  browse: (restaurantId: string, trigger: HTMLButtonElement) => void;
  more: () => void;
  disabled: boolean;
};

const allergenNames: Record<Allergen, string> = { peanut: "peanut", tree_nut: "tree nuts", dairy: "dairy", egg: "egg", gluten: "gluten", soy: "soy", shellfish: "shellfish" };

export function dietLabel(dish: Offer["best"]) {
  if (dish.jain_friendly) return "Jain";
  return dish.veg_type === "veg" ? "Veg" : dish.veg_type === "egg" ? "Contains egg" : "Non-veg";
}

/** Declared allergens in words. Missing data is never presented as safety. */
export function allergenText(allergens: Allergen[]) {
  return allergens.length ? "Contains " + allergens.map((allergen) => allergenNames[allergen]).join(", ") : "No allergens listed";
}

type CardReason = NonNullable<ChatResult["reasons"]>[number];

function OfferCard({ offer, position, swapping, actions, reason, eager }: {
  offer: Offer; position: number; swapping: boolean; actions: OfferActions; reason?: CardReason; eager: boolean;
}) {
  const { base, variant } = displayDish(offer.best.name);
  const dish = offer.best;
  return (
    <article aria-label={`Option ${position}: ${dish.name}`} className="flex h-full flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-[0_1px_2px_rgba(50,21,42,0.04)]">
      <div className="relative">
        <DishArt name={dish.name} eager={eager} className="h-40 @[34rem]/list:h-44 @[52rem]/list:h-48" />
        <div className="absolute top-3 left-3 flex flex-wrap items-center gap-2 pr-3">
          <span aria-hidden="true" className="grid size-9 place-items-center rounded-lg bg-card text-lg font-bold shadow-sm">{position}</span>
          {reason?.badge && <span className="inline-flex min-h-8 items-center gap-1 rounded-full bg-card/95 px-3 text-sm font-semibold shadow-sm"><Check aria-hidden="true" className="size-4 text-tomato-ink" />{reason.badge}</span>}
        </div>
      </div>
      <div className="flex flex-1 flex-col px-4 pt-3 pb-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className="min-w-0 font-display text-[1.375rem] leading-7 break-words">{base}</h3>
          <strong className="pt-0.5 text-xl font-semibold tabular-nums">{rupees.format(dish.price)}</strong>
        </div>
        <p className="mt-1 text-[15px] text-muted-foreground">{variant ? `${variant} · ` : ""}{offer.restaurant.name}</p>
        <ul className="mt-2 space-y-1 text-[15px]">
          <li className="flex items-center gap-2"><Star aria-hidden="true" className="size-4 shrink-0 fill-tomato text-tomato" />
            <span><span className="font-semibold">{dish.rating}</span> dish · {offer.restaurant.rating} restaurant</span></li>
          <li className="flex items-center gap-2"><Clock aria-hidden="true" className="size-4 shrink-0" />
            <span>{dish.eta} min · {dietLabel(dish)} · Spice {dish.spice_level}/5</span></li>
          <li className="flex items-center gap-2">{dish.allergens.length
            ? <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning" /> : <Leaf aria-hidden="true" className="size-4 shrink-0 text-success" />}
            <span>{allergenText(dish.allergens)}</span></li>
        </ul>
        {reason && <p className="mt-3 rounded-xl bg-blush px-3 py-2 text-sm">{reason.text}</p>}
        <div aria-hidden="true" className="min-h-3 flex-1" />
        <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
          <Button variant="link" className="min-h-11 text-base" disabled={actions.disabled} onClick={() => actions.menu(offer)}>View menu</Button>
          {swapping
            ? <Button disabled={actions.disabled} onClick={() => actions.swap(offer)}>Swap to this</Button>
            : <Button variant="outline" className="px-4" disabled={actions.disabled} onClick={() => actions.add(offer)}><Plus aria-hidden="true" />Add<span className="sr-only"> to cart</span></Button>}
        </div>
      </div>
    </article>
  );
}

/**
 * Horizontally scrollable recommendations with stable position numbers. The
 * numbers come from the server's list, so scrolling never renumbers options and
 * "add the fifth one" always means the card labelled 5. The card count follows
 * the space available to the list, not the window.
 */
export function OfferCarousel({ offers, list, reasons, swapping, latest, actions, heading = "list", aside, intro }: {
  offers: Offer[]; list: ChatResult["list"]; reasons?: ChatResult["reasons"]; swapping: boolean; latest: boolean; actions: OfferActions;
  /** "hero" for the welcome section's large heading. */
  heading?: "list" | "hero";
  /** Extra header controls, such as Listen and Tool activity. */
  aside?: ReactNode;
  /** Text shown under the heading, such as the welcome reply. */
  intro?: ReactNode;
}) {
  const explained = new Map((reasons ?? []).map((reason) => [reason.dish_id, reason]));
  const scroller = useRef<HTMLUListElement>(null);
  const [current, setCurrent] = useState(0);
  const start = list?.start ?? 1;
  const step = (direction: 1 | -1) => {
    const node = scroller.current;
    if (!node) return;
    const card = node.querySelector<HTMLElement>("li");
    node.scrollBy({ left: direction * ((card?.offsetWidth ?? 280) + 16), behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  const onScroll = useCallback(() => {
    const node = scroller.current;
    const card = node?.querySelector<HTMLElement>("li");
    if (!node || !card) return;
    setCurrent(Math.min(offers.length - 1, Math.round(node.scrollLeft / (card.offsetWidth + 16))));
  }, [offers.length]);
  const onKey = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "ArrowRight") { event.preventDefault(); step(1); }
    if (event.key === "ArrowLeft") { event.preventDefault(); step(-1); }
  };
  const end = start + offers.length - 1;
  const counts = list?.matching !== undefined && list.kind !== "menu" ? `${start === 1 ? "" : "Options "}${start}–${end} of ${list.matching}`
    : list?.kind === "menu" && list.total !== undefined ? `${list.matching ?? offers.length} of ${list.total} dishes fit your restrictions` : "";
  const label = list?.kind === "replacements" ? "Replacement options" : list?.kind === "menu" ? "Menu dishes" : "Matching dishes";
  const title = list?.title ?? label;
  const arrows = offers.length > 1;
  return (
    <section aria-label={title} className="@container/list min-w-0 space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className={heading === "hero" ? "font-display text-[2rem] leading-tight @[40rem]/list:text-[2.5rem]" : "font-display text-[1.75rem] leading-tight @[40rem]/list:text-[2.25rem]"}>{title}</h3>
          {counts && <p className="mt-0.5 text-sm text-muted-foreground">{counts}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {aside}
          {list?.restaurant_id && <Button variant="outline" className="px-3 text-sm" onClick={event => actions.browse(list.restaurant_id!, event.currentTarget)}><UtensilsCrossed aria-hidden="true" />Browse full menu</Button>}
          {arrows && <>
            <Button variant="outline" size="icon" className="hidden rounded-full @[34rem]/list:inline-flex" aria-label="Previous options" onClick={() => step(-1)}><ChevronLeft aria-hidden="true" className="size-5" /></Button>
            <Button variant="outline" size="icon" className="hidden rounded-full @[34rem]/list:inline-flex" aria-label="Next options" onClick={() => step(1)}><ChevronRight aria-hidden="true" className="size-5" /></Button>
          </>}
        </div>
      </div>
      {intro}
      <ul ref={scroller} aria-label={label} tabIndex={0} onKeyDown={onKey} onScroll={onScroll}
        className="-mx-1 flex snap-x snap-mandatory scroll-px-1 gap-4 overflow-x-auto overscroll-x-contain px-1 pt-1 pb-3 [scrollbar-width:thin] focus-visible:outline-offset-4">
        {offers.map((offer, index) => (
          <li key={offer.best.dish_id} className="shrink-0 grow-0 basis-[86%] snap-start @[34rem]/list:basis-[calc(50%-0.5rem)] @[52rem]/list:basis-[calc(33.333%-0.667rem)]">
            <OfferCard offer={offer} eager={heading === "hero" && index === 0} position={start + index}
              swapping={swapping} actions={actions} reason={explained.get(offer.best.dish_id)} />
          </li>
        ))}
        {latest && list?.next_offset != null && (
          <li className="flex shrink-0 grow-0 basis-[60%] snap-start items-center justify-center rounded-2xl border border-dashed border-input @[34rem]/list:basis-[30%]">
            <Button variant="outline" disabled={actions.disabled} onClick={actions.more}>Show more options</Button>
          </li>
        )}
      </ul>
      {arrows && (
        <div className="flex items-center justify-center gap-6 @[34rem]/list:hidden">
          <Button variant="outline" size="icon" className="rounded-full" aria-label="Previous options" onClick={() => step(-1)}><ChevronLeft aria-hidden="true" className="size-5" /></Button>
          <p className="min-w-16 text-center text-base tabular-nums" aria-hidden="true">{start + current} of {end}</p>
          <Button variant="outline" size="icon" className="rounded-full" aria-label="Next options" onClick={() => step(1)}><ChevronRight aria-hidden="true" className="size-5" /></Button>
        </div>
      )}
    </section>
  );
}
