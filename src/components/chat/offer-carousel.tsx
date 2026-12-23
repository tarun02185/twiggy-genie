"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useRef, type KeyboardEvent } from "react";
import type { ChatResult } from "../../contracts/chat";
import type { Offer } from "../../contracts/discovery";
import { Button } from "../ui/button";

const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

export type OfferActions = {
  add: (offer: Offer) => void;
  swap: (offer: Offer) => void;
  menu: (offer: Offer) => void;
  browse: (restaurantId: string) => void;
  more: () => void;
  disabled: boolean;
};

function dietLabel(offer: Offer) {
  if (offer.best.jain_friendly) return "Jain";
  return offer.best.veg_type === "veg" ? "Vegetarian" : offer.best.veg_type === "egg" ? "Contains egg" : "Non-vegetarian";
}

type CardReason = NonNullable<ChatResult["reasons"]>[number];

function OfferCard({ offer, position, swapping, actions, reason }: { offer: Offer; position: number; swapping: boolean; actions: OfferActions; reason?: CardReason }) {
  return (
    <article aria-label={`Option ${position}: ${offer.best.name}`} className="flex h-full flex-col rounded-2xl border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary text-sm font-bold text-primary">{position}</span>
        <div className="min-w-0">
          <h3 className="font-semibold leading-6 break-words">{offer.best.name}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{offer.restaurant.name}</p>
        </div>
      </div>
      {reason?.badge && <p className="mt-3 w-fit rounded-full bg-secondary px-2.5 py-0.5 text-xs font-semibold text-primary">{reason.badge}</p>}
      {reason && <p className="mt-2 text-sm">{reason.text}</p>}
      <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <strong>{rupees.format(offer.best.price)}</strong>
        <span className="text-muted-foreground">{offer.best.eta} min estimated</span>
      </p>
      <p className="mt-2 text-sm text-muted-foreground">Spice {offer.best.spice_level}/5 · Dish {offer.best.rating}/5 · Restaurant {offer.restaurant.rating}/5</p>
      <p className="text-sm text-muted-foreground">{dietLabel(offer)} · {offer.best.allergens.length ? `Declared allergens: ${offer.best.allergens.join(", ")}` : "No allergens listed"}</p>
      <div className="mt-auto flex flex-wrap gap-2 pt-3">
        {swapping
          ? <Button className="h-11" disabled={actions.disabled} onClick={() => actions.swap(offer)}>Swap to this</Button>
          : <Button className="h-11" disabled={actions.disabled} onClick={() => actions.add(offer)}>Add to cart</Button>}
        <Button className="h-11" variant="outline" disabled={actions.disabled} onClick={() => actions.menu(offer)}>View menu</Button>
      </div>
    </article>
  );
}

/**
 * Horizontally scrollable recommendations with stable position numbers. The
 * numbers come from the server's list, so scrolling never renumbers options and
 * "add the fifth one" always means the card labelled 5.
 */
export function OfferCarousel({ offers, list, reasons, swapping, latest, actions }: {
  offers: Offer[]; list: ChatResult["list"]; reasons?: ChatResult["reasons"]; swapping: boolean; latest: boolean; actions: OfferActions;
}) {
  const explained = new Map((reasons ?? []).map((reason) => [reason.dish_id, reason]));
  const scroller = useRef<HTMLUListElement>(null);
  const start = list?.start ?? 1;
  const step = (direction: 1 | -1) => {
    const node = scroller.current;
    if (!node) return;
    const card = node.querySelector<HTMLElement>("li");
    node.scrollBy({ left: direction * ((card?.offsetWidth ?? 280) + 12), behavior: "smooth" });
  };
  const onKey = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "ArrowRight") { event.preventDefault(); step(1); }
    if (event.key === "ArrowLeft") { event.preventDefault(); step(-1); }
  };
  const end = start + offers.length - 1;
  const counts = list?.matching !== undefined && list.kind !== "menu" ? `${start === 1 ? "" : "Options "}${start}–${end} of ${list.matching}`
    : list?.kind === "menu" && list.total !== undefined ? `${list.matching ?? offers.length} of ${list.total} dishes fit your restrictions` : "";
  const label = list?.kind === "replacements" ? "Replacement options" : list?.kind === "menu" ? "Menu dishes" : "Matching dishes";
  return (
    <section aria-label={list?.title ?? label} className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">
          {list?.title ?? label}{counts && <span className="font-normal text-muted-foreground"> · {counts}</span>}
        </p>
        <div className="flex items-center gap-1">
          {list?.restaurant_id && <Button variant="ghost" className="h-9" onClick={() => actions.browse(list.restaurant_id!)}>Browse full menu</Button>}
          <Button variant="outline" size="icon" className="hidden size-9 sm:inline-flex" aria-label="Previous options" onClick={() => step(-1)}><ChevronLeft aria-hidden="true" /></Button>
          <Button variant="outline" size="icon" className="hidden size-9 sm:inline-flex" aria-label="Next options" onClick={() => step(1)}><ChevronRight aria-hidden="true" /></Button>
        </div>
      </div>
      <ul ref={scroller} aria-label={label} tabIndex={0} onKeyDown={onKey}
        className="flex snap-x snap-mandatory scroll-smooth gap-3 overflow-x-auto overscroll-x-contain pb-2 [scrollbar-width:thin]">
        {offers.map((offer, index) => (
          <li key={offer.best.dish_id} className="shrink-0 grow-0 basis-[75%] snap-start sm:basis-[calc(50%-0.375rem)] xl:basis-[calc(33.333%-0.5rem)]">
            <OfferCard offer={offer} position={start + index} swapping={swapping} actions={actions} reason={explained.get(offer.best.dish_id)} />
          </li>
        ))}
        {latest && list?.next_offset != null && (
          <li className="flex shrink-0 grow-0 basis-[55%] snap-start items-center justify-center sm:basis-[30%]">
            <Button variant="outline" className="h-11" disabled={actions.disabled} onClick={actions.more}>Show more options</Button>
          </li>
        )}
      </ul>
    </section>
  );
}
