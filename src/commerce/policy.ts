import type { Dish, Filters, Restaurant } from "../contracts/discovery";
import type { Allergen, Diet } from "../contracts/identity";
import { haversineKm } from "./distance";
import { CommerceError } from "./error";

export type Point = { lat: number; lng: number };
export type DiscoveryProfile = { diet: Diet; allergens: Allergen[]; budgetPaise: number | null };

const allowedTypes: Record<Diet, readonly Dish["veg_type"][]> = {
  veg: ["veg"], jain: ["veg"], eggetarian: ["veg", "egg"], nonveg: ["veg", "egg", "nonveg"],
};
const equivalent = new Map([["dosas", "dosa"], ["dhosai", "dosa"], ["dosai", "dosa"], ["biriyani", "biryani"]]);

export function normalizedName(text: string): string {
  const tokens = text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return tokens.map((token) => equivalent.get(token) ?? token).join(" ");
}

export function travelMinutes(origin: Point, destination: Point): number {
  return Math.ceil(60 * haversineKm(origin, destination) / 20);
}

const diets: Diet[] = ["jain", "veg", "eggetarian", "nonveg"];
const ceilings = ["max_price", "max_total", "max_eta", "max_spice"] as const;
const floors = ["min_rating", "min_dish_rating", "min_spice"] as const;

export function mergeRestrictions(current: Filters, incoming: Filters): Filters {
  const merged: Filters = {};
  const diet = diets.find((value) => current.diet === value || incoming.diet === value);
  if (diet) merged.diet = diet;
  const avoid = [...new Set([...(current.avoid ?? []), ...(incoming.avoid ?? [])])].sort();
  if (avoid.length) merged.avoid = avoid;
  for (const key of ceilings) {
    const value = Math.min(current[key] ?? Infinity, incoming[key] ?? Infinity);
    if (Number.isFinite(value)) merged[key] = value;
  }
  for (const key of floors) {
    const value = Math.max(current[key] ?? -Infinity, incoming[key] ?? -Infinity);
    if (Number.isFinite(value)) merged[key] = value;
  }
  const cuisine = current.cuisine ?? incoming.cuisine;
  if (cuisine) merged.cuisine = normalizedName(cuisine);
  if ((current.cuisine && incoming.cuisine && normalizedName(current.cuisine) !== normalizedName(incoming.cuisine))
    || (merged.min_spice ?? 0) > (merged.max_spice ?? 5)) {
    throw new CommerceError("FILTER_CONFLICT", "These filters conflict with the existing restrictions.");
  }
  return merged;
}

export function limitInr(profile: DiscoveryProfile, filters: Filters): number | null {
  const limit = Math.min(profile.budgetPaise === null ? Infinity : profile.budgetPaise / 100, filters.max_total ?? Infinity);
  return Number.isFinite(limit) ? limit : null;
}

export function offerViolation(profile: DiscoveryProfile, filters: Filters, restaurant: Restaurant, dish: Dish) {
  if (!restaurant.is_open) return "CLOSED";
  if (!allowedTypes[profile.diet].includes(dish.veg_type)
    || (filters.diet && !allowedTypes[filters.diet].includes(dish.veg_type))
    || ((profile.diet === "jain" || filters.diet === "jain") && !dish.jain_friendly)) return "DIET_CONFLICT";
  const rejected = new Set([...profile.allergens, ...(filters.avoid ?? [])]);
  if ((dish.veg_type === "egg" && rejected.has("egg"))
    || dish.allergens.some((allergen) => rejected.has(allergen))) return "ALLERGEN_CONFLICT";
  if (dish.price > (filters.max_price ?? Infinity)) return "BUDGET_EXCEEDED";
  if (dish.eta > (filters.max_eta ?? Infinity)) return "ETA_EXCEEDED";
  if (restaurant.rating < (filters.min_rating ?? 0) || dish.rating < (filters.min_dish_rating ?? 0)
    || dish.spice_level < (filters.min_spice ?? 0) || dish.spice_level > (filters.max_spice ?? 5)
    || (filters.cuisine && normalizedName(restaurant.cuisine) !== normalizedName(filters.cuisine))) return "FILTER_CONFLICT";
  return null;
}

export function evaluateOffer(
  profile: DiscoveryProfile,
  filters: Filters,
  restaurant: Restaurant,
  dish: Dish,
): boolean {
  return dish.price <= (limitInr(profile, filters) ?? Infinity) && !offerViolation(profile, filters, restaurant, dish);
}
