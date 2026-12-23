import { dishProfile } from "../commerce/dish-map";
import { normalizedName } from "../commerce/policy";
import type { DeliveredOrder } from "./history";

// A content-based taste profile from delivered orders (P07.6 design, section 3).
// Three separate namespaces of categorical features: restaurant cuisine, canonical
// base and family tags. Each mapped dish vector has length sqrt(3).

export type Vector = Map<string, number>;

export type ReorderEvidence = {
  dishId: string;
  restaurantId: string;
  name: string;
  /** Distinct delivered orders containing this exact dish ID. */
  count: number;
  /** Part of the most recent delivered order. */
  latest: boolean;
  /** Position of the newest order containing it (0 = latest). */
  newest: number;
};

export type Taste = {
  /** Delivered orders in the window (n). */
  orders: number;
  /** Orders with savoury spice evidence (n_s). */
  spiceOrders: number;
  vector: Vector;
  spiceMean: number | null;
  /** Restaurant ID → recency-weighted share of orders. */
  familiarity: Map<string, number>;
  reorder: Map<string, ReorderEvidence>;
};

export const halfLifeDays = 30;
export const recencyWeight = (ageDays: number) => 2 ** (-ageDays / halfLifeDays);

export function dishVector(cuisine: string, name: string): Vector {
  const profile = dishProfile(name);
  const vector: Vector = new Map([["cuisine:" + normalizedName(cuisine), 1], ["base:" + profile.base, 1]]);
  const share = 1 / Math.sqrt(profile.families.length);
  for (const family of profile.families) vector.set("family:" + family, share);
  return vector;
}

function mean(vectors: Vector[]): Vector {
  const sum: Vector = new Map();
  for (const vector of vectors) for (const [key, value] of vector) sum.set(key, (sum.get(key) ?? 0) + value / vectors.length);
  return sum;
}

export function norm(vector: Vector) {
  let total = 0;
  for (const value of vector.values()) total += value * value;
  return Math.sqrt(total);
}

export function cosine(left: Vector, right: Vector) {
  const a = norm(left);
  const b = norm(right);
  if (!a || !b) return 0;
  let dot = 0;
  for (const [key, value] of left) dot += value * (right.get(key) ?? 0);
  return dot / (a * b);
}

export function buildTaste(history: readonly DeliveredOrder[]): Taste {
  const vectors: { weight: number; vector: Vector }[] = [];
  const spices: { weight: number; spice: number }[] = [];
  const byRestaurant = new Map<string, number>();
  const reorder = new Map<string, ReorderEvidence>();
  let total = 0;
  history.forEach((order, index) => {
    const weight = recencyWeight(order.ageDays);
    total += weight;
    byRestaurant.set(order.restaurantId, (byRestaurant.get(order.restaurantId) ?? 0) + weight);
    // Distinct offers per order (ten portions are one observation), grouped by base.
    const offers = new Map(order.lines.map((line) => [line.dishId, line]));
    const bases = new Map<string, { vectors: Vector[]; spices: number[]; dessert: boolean }>();
    for (const line of offers.values()) {
      const profile = dishProfile(line.name);
      const entry = bases.get(profile.base) ?? { vectors: [], spices: [], dessert: profile.dessert };
      entry.vectors.push(dishVector(order.cuisine, line.name));
      entry.spices.push(line.spice);
      bases.set(profile.base, entry);
      const known = reorder.get(line.dishId);
      if (known) known.count++;
      else reorder.set(line.dishId, { dishId: line.dishId, restaurantId: order.restaurantId, name: line.name, count: 1, latest: index === 0, newest: index });
    }
    if (bases.size) vectors.push({ weight, vector: mean([...bases.values()].map((base) => mean(base.vectors))) });
    // Spice: savoury bases only; dessert-only orders give no spice evidence.
    const savoury = [...bases.values()].filter((base) => !base.dessert);
    if (savoury.length) {
      const perBase = savoury.map((base) => base.spices.reduce((sum, value) => sum + value, 0) / base.spices.length);
      spices.push({ weight, spice: perBase.reduce((sum, value) => sum + value, 0) / perBase.length });
    }
  });
  const vector: Vector = new Map();
  const weightSum = vectors.reduce((sum, entry) => sum + entry.weight, 0);
  for (const { weight, vector: orderVector } of vectors) {
    for (const [key, value] of orderVector) vector.set(key, (vector.get(key) ?? 0) + weight * value / weightSum);
  }
  const spiceWeight = spices.reduce((sum, entry) => sum + entry.weight, 0);
  const familiarity = new Map([...byRestaurant].map(([id, weight]) => [id, weight / total]));
  return {
    orders: history.length,
    spiceOrders: spices.length,
    vector,
    spiceMean: spices.length ? spices.reduce((sum, entry) => sum + entry.weight * entry.spice, 0) / spiceWeight : null,
    familiarity,
    reorder,
  };
}

/** Confidence for affinity and familiarity (n orders) or spice (n_s orders): one order gives 20%, five give 100%. */
export const confidence = (count: number) => Math.min(count / 5, 1);

/** A unique exact dish delivered in at least two orders. */
export function usualDish(taste: Taste): ReorderEvidence | null {
  const sorted = [...taste.reorder.values()].sort((a, b) => b.count - a.count);
  return sorted[0] && sorted[0].count >= 2 && sorted[0].count !== sorted[1]?.count ? sorted[0] : null;
}

/** Every exact dish tied for the highest repeated count (two or more deliveries). */
export function topRepeats(taste: Taste): ReorderEvidence[] {
  const max = Math.max(0, ...[...taste.reorder.values()].map((entry) => entry.count));
  if (max < 2) return [];
  return [...taste.reorder.values()].filter((entry) => entry.count === max).sort((a, b) => a.newest - b.newest || a.dishId.localeCompare(b.dishId));
}
