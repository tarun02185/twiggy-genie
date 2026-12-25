import { baseLabel, dishProfile } from "../commerce/dish-map";
import { normalizedName } from "../commerce/policy";
import type { Offer } from "../contracts/discovery";
import { reasonSchema, reasonsKey, type Reason } from "../contracts/reasons";
import { rupees } from "./language";

// Trusted server-side adapter for private recommendation reasons. It reads the
// `_meta` entry of a Genie search result, keeps only allowlisted codes whose
// evidence matches the returned offers, and renders fixed owner-facing text.
// The raw metadata object is never stored, logged, streamed or sent to a model.

/** Validated reasons for returned offers. Malformed, unknown-ID or unsupported entries are dropped. */
export function readReasons(meta: unknown, offers: readonly Offer[]): Map<string, Reason> {
  const valid = new Map<string, Reason>();
  if (!meta || typeof meta !== "object") return valid;
  const entries = (meta as Record<string, unknown>)[reasonsKey];
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) return valid;
  const returned = new Map(offers.map((offer) => [offer.best.dish_id, offer]));
  for (const [id, value] of Object.entries(entries as Record<string, unknown>)) {
    const offer = returned.get(id);
    const parsed = reasonSchema.safeParse(value);
    if (!offer || !parsed.success) continue;
    const reason = parsed.data;
    const profile = dishProfile(offer.best.name);
    if (reason.code === "meal" && profile.fit[reason.evidence.meal] !== "H") continue;
    if (reason.code === "affinity") {
      const { kind, label } = reason.evidence;
      const supported = kind === "base" ? profile.mapped && profile.base === label
        : kind === "family" ? profile.mapped && profile.families.includes(label)
          : normalizedName(label) === normalizedName(offer.restaurant.cuisine);
      if (!supported) continue;
    }
    valid.set(id, reason);
  }
  return valid;
}

/** Neutral display facts used whenever no supported reason exists. */
export function neutralText(offer: Offer) {
  return rupees(offer.best.price) + " · about " + offer.best.eta + " min";
}

/** One short supported explanation for an owner-visible card. */
export function reasonText(reason: Reason | undefined, offer: Offer): string {
  if (!reason) return neutralText(offer);
  switch (reason.code) {
    case "affinity": {
      const { kind, label } = reason.evidence;
      if (kind === "base") return "Like the " + (baseLabel(label) ?? label) + " you've ordered before";
      if (kind === "family") return "Similar to the " + label.replace(/-/g, " ") + " dishes you've ordered";
      return offer.restaurant.cuisine + ", like your past orders";
    }
    case "spice": return "Spice " + offer.best.spice_level + "/5, close to what you usually order";
    case "meal": return "A good pick for " + reason.evidence.meal;
    case "rating": return "Dish " + offer.best.rating + "/5 · restaurant " + offer.restaurant.rating + "/5";
    case "speed": return "About " + offer.best.eta + " min, faster than the other matches on average";
    case "affordability": return rupees(offer.best.price) + ", cheaper than the other matches on average";
    case "familiarity": return "From " + offer.restaurant.name + ", where you've ordered before";
  }
}
