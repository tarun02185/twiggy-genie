import type { Dish, Filters, Restaurant } from "../contracts/discovery";
import type { Allergen, Diet } from "../contracts/identity";
import { haversineKm } from "./distance";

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

export function evaluateOffer(
  profile: DiscoveryProfile,
  filters: Filters,
  restaurant: Restaurant,
  dish: Dish,
): boolean {
  const rejected = new Set([...profile.allergens, ...(filters.avoid ?? [])]);
  const spendLimit = Math.min(profile.budgetPaise === null ? Infinity : profile.budgetPaise / 100, filters.max_total ?? Infinity);
  return restaurant.is_open
    && allowedTypes[profile.diet].includes(dish.veg_type)
    && (!filters.diet || allowedTypes[filters.diet].includes(dish.veg_type))
    && ((profile.diet !== "jain" && filters.diet !== "jain") || dish.jain_friendly)
    && !(dish.veg_type === "egg" && rejected.has("egg"))
    && !dish.allergens.some((allergen) => rejected.has(allergen))
    && dish.price <= spendLimit
    && dish.price <= (filters.max_price ?? Infinity)
    && restaurant.rating >= (filters.min_rating ?? 0)
    && dish.rating >= (filters.min_dish_rating ?? 0)
    && dish.eta <= (filters.max_eta ?? Infinity)
    && dish.spice_level >= (filters.min_spice ?? 0)
    && dish.spice_level <= (filters.max_spice ?? 5)
    && (!filters.cuisine || normalizedName(restaurant.cuisine) === normalizedName(filters.cuisine));
}
