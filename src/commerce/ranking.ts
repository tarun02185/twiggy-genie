import type { Offer, Preferences } from "../contracts/discovery";
import { normalizedName } from "./policy";

// Deterministic, explainable ranking for offers that have already passed every
// hard rule in policy.ts. Nothing here can make an ineligible dish eligible.
//
// Order of keys (lexicographic, each one only breaks ties of the previous):
//   1. exact name match for the query
//   2. where the query matched: dish name before restaurant or cuisine name
//   3. distance from the soft preferences (spice band, preferred cuisine)
//   4. explicitly named meal fit (high, medium, low) for dish searches, when supplied
//   5. dish rating, restaurant rating, ETA, price, dish ID
//
// A high rating therefore never outranks a dish that is closer to what the
// customer asked for. Personalized Genie ordering (recommend.ts) keeps keys 1-3
// as relevance groups and scores only within them.

export type RankedOffer = {
  offer: Offer; exact: boolean; tier: number; gap: number;
  /** Named meal fit rank (0 high, 1 medium, 2 low); absent means no named meal. */
  meal?: number;
  /** Explicit relevance group for diversity; defaults to the match and preference keys. */
  group?: string;
};

const cuisineWeight = 2;

export function spiceGap(level: number, prefer: Preferences | undefined) {
  if (!prefer) return 0;
  return Math.max(0, (prefer.min_spice ?? 0) - level) + Math.max(0, level - (prefer.max_spice ?? 5));
}

export function preferenceGap(offer: Offer, prefer: Preferences | undefined) {
  if (!prefer) return 0;
  const cuisine = prefer.cuisine && normalizedName(offer.restaurant.cuisine) !== normalizedName(prefer.cuisine) ? cuisineWeight : 0;
  return spiceGap(offer.best.spice_level, prefer) + cuisine;
}

/** Which soft preferences an offer does not meet, in plain words for explanations. */
export function unmetPreferences(offer: Offer, prefer: Preferences | undefined): string[] {
  if (!prefer) return [];
  const unmet: string[] = [];
  const level = offer.best.spice_level;
  if (prefer.min_spice !== undefined && level < prefer.min_spice) unmet.push("spice");
  if (prefer.max_spice !== undefined && level > prefer.max_spice) unmet.push("spice");
  if (prefer.cuisine && normalizedName(offer.restaurant.cuisine) !== normalizedName(prefer.cuisine)) unmet.push("cuisine");
  return unmet;
}

/**
 * Match tier for a query. 0 = exact dish or restaurant name, 1 = every token in
 * the dish name, 2 = tokens found only across restaurant or cuisine names.
 * Returns null when a significant token is missing everywhere.
 */
export function queryTier(offer: Offer, query: string, menu: boolean): number | null {
  if (!query) return 1;
  const dish = normalizedName(offer.best.name);
  const restaurant = normalizedName(offer.restaurant.name);
  const terms = query.split(" ");
  const dishWords = new Set(dish.split(" "));
  // Plural-tolerant both ways: "dosas" finds "Dosa", and "dessert" finds the "Desserts" cuisine (P09-R3).
  const has = (words: Set<string>, term: string) => words.has(term) || words.has(term + "s") || (term.endsWith("s") && words.has(term.slice(0, -1)));
  if (dish === query || (!menu && restaurant === query)) return 0;
  if (terms.every((term) => has(dishWords, term))) return 1;
  if (menu) return null;
  const all = new Set(`${dish} ${restaurant} ${normalizedName(offer.restaurant.cuisine)}`.split(" "));
  return terms.every((term) => has(all, term)) ? 2 : null;
}

export function compareRanked(left: RankedOffer, right: RankedOffer) {
  return Number(right.exact) - Number(left.exact)
    || left.tier - right.tier
    || left.gap - right.gap
    || (left.meal ?? 0) - (right.meal ?? 0)
    || right.offer.best.rating - left.offer.best.rating
    || right.offer.restaurant.rating - left.offer.restaurant.rating
    || left.offer.best.eta - right.offer.best.eta
    || left.offer.best.price - right.offer.best.price
    || left.offer.best.dish_id.localeCompare(right.offer.best.dish_id);
}

/** Base dish name without the size or variant suffix, e.g. "Millet Khichdi (Combo)" → "millet khichdi". */
export function baseDishName(name: string) {
  return normalizedName(name.replace(/\([^)]*\)/g, " "));
}

/**
 * Within each group of equally good matches, surface meaningfully different
 * options first. With `restaurants`, entries are dealt round-robin across
 * restaurants (each restaurant's best dish, then each one's second, ...), keeping
 * the existing order inside each round. Repeats of a dish name already shown are
 * deferred within their round. Nothing moves above a closer match or is dropped.
 */
const groupOf = (entry: RankedOffer) => entry.group ?? `${entry.exact}|${entry.tier}|${entry.gap}|${entry.meal ?? 0}`;

export function diversify(ranked: RankedOffer[], options: { restaurants?: boolean; base?: (name: string) => string } = {}): RankedOffer[] {
  const output: RankedOffer[] = [];
  const seen = new Set<string>();
  const baseOf = options.base ?? baseDishName;
  let index = 0;
  while (index < ranked.length) {
    const head = groupOf(ranked[index]);
    let end = index;
    while (end < ranked.length && groupOf(ranked[end]) === head) end++;
    const counts = new Map<string, number>();
    const rounds: RankedOffer[][] = [];
    for (const entry of ranked.slice(index, end)) {
      const restaurant = entry.offer.restaurant.restaurant_id;
      const round = options.restaurants ? counts.get(restaurant) ?? 0 : 0;
      counts.set(restaurant, round + 1);
      (rounds[round] ??= []).push(entry);
    }
    for (const round of rounds) {
      const fresh: RankedOffer[] = [];
      const repeats: RankedOffer[] = [];
      for (const entry of round) {
        const key = baseOf(entry.offer.best.name);
        if (seen.has(key)) repeats.push(entry);
        else { seen.add(key); fresh.push(entry); }
      }
      output.push(...fresh, ...repeats);
    }
    index = end;
  }
  return output;
}
