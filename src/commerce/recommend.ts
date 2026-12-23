import type { Offer } from "../contracts/discovery";
import type { Reason } from "../contracts/reasons";
import { confidence, cosine, dishVector, type Taste } from "../memory/taste";
import { dishProfile, fitRank, fitValue, type Meal } from "./dish-map";
import { normalizedName } from "./policy";
import { diversify, type RankedOffer } from "./ranking";

// Personalized scoring for signed-in Genie dish discovery (P07.6 design, section 4).
// Runs only on offers that already passed every hard rule. Scores are relative
// relevance within one relevance group; they never make an offer eligible.

export const signals = ["affinity", "spice", "meal", "rating", "speed", "affordability", "familiarity"] as const;
export type Signal = (typeof signals)[number];

export type { Reason };

export type ScoreContext = {
  /** Owner taste from delivered orders, or null when memory is off or unavailable. */
  taste: Taste | null;
  /** Implicit clock meal; null when time hints are off, outside the windows, or a meal is named. */
  meal: Meal | null;
};

export type Scored = {
  offer: Offer;
  score: number;
  values: Partial<Record<Signal, number>>;
  weights: Partial<Record<Signal, number>>;
  reason: Reason | null;
};

export const priceFloor = 100;
export const etaFloor = 15;
const epsilon = 1e-9;

/** Inverse min-max scaling with a floor on the range. Equal values all get 0.5. */
export function inverseScale(values: number[], floor: number): number[] {
  const max = Math.max(...values);
  const min = Math.min(...values);
  if (max === min) return values.map(() => 0.5);
  return values.map((value) => (max - value) / Math.max(max - min, floor));
}

export function ratingValue(dish: number, restaurant: number) {
  return Math.min(1, Math.max(0, ((dish + restaurant) / 2 - 3) / 2));
}

/** The shared feature with the largest contribution to affinity; ties prefer base, then family, then cuisine. */
function strongestFeature(taste: Taste, offer: Offer): Extract<Reason, { code: "affinity" }>["evidence"] | null {
  const candidate = dishVector(offer.restaurant.cuisine, offer.best.name);
  let best: { kind: "base" | "family" | "cuisine"; label: string; value: number } | null = null;
  const rank = { base: 0, family: 1, cuisine: 2 } as const;
  for (const [key, value] of candidate) {
    const product = value * (taste.vector.get(key) ?? 0);
    if (product <= epsilon) continue;
    const split = key.indexOf(":");
    const kind = key.slice(0, split) as "base" | "family" | "cuisine";
    const label = key.slice(split + 1);
    if (!best || product > best.value + epsilon || (Math.abs(product - best.value) <= epsilon && rank[kind] < rank[best.kind])) {
      best = { kind, label: kind === "cuisine" ? offer.restaurant.cuisine : label, value: product };
    }
  }
  return best && { kind: best.kind, label: best.label };
}

/** Score one relevance group. Output keeps the input order. */
export function scoreGroup(offers: readonly Offer[], context: ScoreContext): Scored[] {
  const taste = context.taste && context.taste.orders > 0 ? context.taste : null;
  const c = taste ? confidence(taste.orders) : 0;
  const cs = taste ? confidence(taste.spiceOrders) : 0;
  const profiles = offers.map((offer) => dishProfile(offer.best.name));
  const weights: Partial<Record<Signal, number>> = {};
  const values: Partial<Record<Signal, number[]>> = {};

  if (taste && taste.vector.size) {
    weights.affinity = 30 * c;
    values.affinity = offers.map((offer) => cosine(taste.vector, dishVector(offer.restaurant.cuisine, offer.best.name)));
  }
  const savoury = offers.filter((_, index) => !profiles[index].dessert);
  if (taste && taste.spiceMean !== null && savoury.length) {
    const fit = (level: number) => 1 - Math.abs(level - taste.spiceMean!) / 5;
    const savouryMean = savoury.reduce((sum, offer) => sum + fit(offer.best.spice_level), 0) / savoury.length;
    weights.spice = 15 * cs;
    values.spice = offers.map((offer, index) => profiles[index].dessert ? savouryMean : fit(offer.best.spice_level));
  }
  if (context.meal) {
    const meal = context.meal;
    weights.meal = 15;
    values.meal = profiles.map((profile) => fitValue[profile.fit[meal]]);
  }
  weights.rating = 15;
  values.rating = offers.map((offer) => ratingValue(offer.best.rating, offer.restaurant.rating));
  weights.speed = 10;
  values.speed = inverseScale(offers.map((offer) => offer.best.eta), etaFloor);
  weights.affordability = 10;
  values.affordability = inverseScale(offers.map((offer) => offer.best.price), priceFloor);
  if (taste) {
    weights.familiarity = 5 * c;
    values.familiarity = offers.map((offer) => taste.familiarity.get(offer.restaurant.restaurant_id) ?? 0);
  }

  const active = signals.filter((signal) => weights[signal] !== undefined && weights[signal]! > 0);
  const denominator = active.reduce((sum, signal) => sum + weights[signal]!, 0);
  const means = Object.fromEntries(active.map((signal) => [signal, values[signal]!.reduce((sum, value) => sum + value, 0) / offers.length])) as Record<Signal, number>;

  return offers.map((offer, index) => {
    const own = Object.fromEntries(active.map((signal) => [signal, values[signal]![index]])) as Partial<Record<Signal, number>>;
    const score = active.reduce((sum, signal) => sum + weights[signal]! * own[signal]!, 0) / denominator;
    let reason: Reason | null = null;
    if (offers.length > 1) {
      let winner: Signal | null = null;
      let largest = epsilon;
      for (const signal of active) {
        const delta = weights[signal]! * (own[signal]! - means[signal]);
        if (delta > largest + epsilon) { winner = signal; largest = delta; }
      }
      if (winner === "affinity" && taste) {
        const evidence = strongestFeature(taste, offer);
        reason = evidence && { code: "affinity", evidence };
      } else if (winner === "meal" && context.meal) {
        // Only a high-fit dish is described as a meal pick.
        reason = profiles[index].fit[context.meal] === "H" ? { code: "meal", evidence: { meal: context.meal } } : null;
      } else if (winner) {
        reason = { code: winner } as Reason;
      }
    }
    return { offer, score, values: own, weights: Object.fromEntries(active.map((signal) => [signal, weights[signal]])), reason };
  });
}

function tieBreak(left: Offer, right: Offer) {
  return right.best.rating - left.best.rating
    || right.restaurant.rating - left.restaurant.rating
    || left.best.eta - right.best.eta
    || left.best.price - right.best.price
    || left.best.dish_id.localeCompare(right.best.dish_id);
}

export type PersonalOptions = ScoreContext & {
  /** An explicitly requested meal: H before M before L within otherwise comparable matches. */
  named: Meal | null;
  /** Put dessert bases after comparable savoury dishes (broad requests outside snack context). */
  demoteDesserts: boolean;
  /** False for restaurant grouping: keep the pure scored order so the first dish per restaurant is its best. */
  diversify?: boolean;
};

/**
 * Order eligible, query-ranked offers for a personalized search (Genie or personal token). Relevance groups
 * come first (P07.5 match and preference keys, then dessert, then named meal); numerical
 * scores only order offers within a group. Groups stay separate through diversity.
 */
export function personalOrder(ranked: readonly RankedOffer[], options: PersonalOptions) {
  const groups = new Map<string, { key: number[]; entries: RankedOffer[] }>();
  for (const entry of ranked) {
    const profile = dishProfile(entry.offer.best.name);
    const key = [Number(!entry.exact), entry.tier, entry.gap, options.demoteDesserts && profile.dessert ? 1 : 0,
      options.named ? fitRank[profile.fit[options.named]] : 0];
    const id = key.join("|");
    const group = groups.get(id) ?? { key, entries: [] };
    group.entries.push({ ...entry, group: id });
    groups.set(id, group);
  }
  const sorted = [...groups.values()].sort((a, b) => {
    for (let index = 0; index < a.key.length; index++) if (a.key[index] !== b.key[index]) return a.key[index] - b.key[index];
    return 0;
  });
  const reasons = new Map<string, Reason>();
  const ordered: RankedOffer[] = [];
  for (const group of sorted) {
    const scored = scoreGroup(group.entries.map((entry) => entry.offer), { taste: options.taste, meal: options.named ? null : options.meal });
    const withScore = group.entries.map((entry, index) => ({ entry, scored: scored[index] }));
    withScore.sort((a, b) => b.scored.score - a.scored.score || tieBreak(a.entry.offer, b.entry.offer));
    for (const { entry, scored: result } of withScore) {
      if (result.reason) reasons.set(entry.offer.best.dish_id, result.reason);
      ordered.push(entry);
    }
  }
  if (options.diversify === false) return { ordered, reasons };
  return { ordered: diversify(ordered, { restaurants: true, base: (name) => dishProfile(name).base }), reasons };
}

/** Broad discovery: no query, or a query that matched no dish name (cuisine or similar words). */
export function isBroad(ranked: readonly RankedOffer[], query: string) {
  return !normalizedName(query) || !ranked.some((entry) => entry.tier <= 1);
}
