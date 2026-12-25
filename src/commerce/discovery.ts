import { z } from "zod";
import { and, eq, gt, sql } from "drizzle-orm";
import { turns } from "../db/schema";
import { swapLookup } from "../db/repositories/conversations";
import type { Dish, Filters, Offer, Preferences, Restaurant, UnavailableDish, menuInput, searchInput } from "../contracts/discovery";
import type { Database } from "../db/client";
import { assessBasket, getBasket } from "./cart";
import { cityDishes, menuDish, readOnly, type Profile, type Transaction } from "./catalogue";
import { CommerceError } from "./error";
import { limitInr, mergeRestrictions, normalizedName, offerViolation } from "./policy";
import { compareRanked, diversify, preferenceGap, queryTier, type RankedOffer } from "./ranking";
import { dessertIntent, dishProfile, fitRank, type Meal } from "./dish-map";
import { isBroad, personalOrder, type Reason } from "./recommend";
import type { Taste } from "../memory/taste";

function page<T>(items: T[], limit: number, offset: number) {
  const result = items.slice(offset, offset + limit);
  return { items: result, next_offset: offset + result.length < items.length ? offset + result.length : null };
}

const allergenNames: Record<string, string> = {
  peanut: "peanuts", tree_nut: "tree nuts", dairy: "dairy", egg: "egg", gluten: "gluten", soy: "soy", shellfish: "shellfish",
};

/** Plain-language reason an offer cannot be added, for menu browsing. Never used to relax a rule. */
export function unavailableReason(profile: Profile, filters: Filters, restaurant: Restaurant, dish: Dish): { code: string; reason: string } | null {
  const code = offerViolation(profile, filters, restaurant, dish);
  const limit = limitInr(profile, filters);
  if (!code) {
    return limit !== null && dish.price > limit ? { code: "BUDGET_EXCEEDED", reason: `₹${dish.price} is above your ₹${limit} budget` } : null;
  }
  if (code === "CLOSED") return { code, reason: "This restaurant is closed right now" };
  if (code === "DIET_CONFLICT") {
    const reason = dish.veg_type === "nonveg" ? "Non-vegetarian" : dish.veg_type === "egg" ? "Contains egg" : "Not Jain-friendly";
    return { code, reason };
  }
  if (code === "ALLERGEN_CONFLICT") {
    const avoided = new Set([...profile.allergens, ...(filters.avoid ?? [])]);
    const found = dish.allergens.filter((allergen) => avoided.has(allergen));
    if (dish.veg_type === "egg" && avoided.has("egg") && !found.includes("egg")) found.push("egg");
    return { code, reason: "Contains " + found.map((allergen) => allergenNames[allergen] ?? allergen).join(" and ") };
  }
  if (code === "BUDGET_EXCEEDED") return { code, reason: `₹${dish.price} is above your ₹${filters.max_price} per-item limit` };
  if (code === "ETA_EXCEEDED") return { code, reason: `About ${dish.eta} min, over your ${filters.max_eta}-minute limit` };
  if (dish.spice_level < (filters.min_spice ?? 0) || dish.spice_level > (filters.max_spice ?? 5)) {
    return { code, reason: `Spice ${dish.spice_level}/5 is outside your spice range` };
  }
  if (filters.cuisine && normalizedName(restaurant.cuisine) !== normalizedName(filters.cuisine)) return { code, reason: "Different cuisine from your filter" };
  return { code, reason: "Below your rating filter" };
}

async function findOffers(tx: Transaction, ownerId: string, filters: Filters, options: {
  restaurantId?: string; turnId?: string; prefer?: Preferences; explain?: boolean;
} = {}) {
  const { restaurantId, turnId, prefer, explain } = options;
  mergeRestrictions({}, filters);
  const { profile, basket } = await getBasket(tx, ownerId);
  const catalogue = await cityDishes(tx, profile, restaurantId, Boolean(explain));
  const [turn] = turnId ? await tx.select({ plan: turns.plan }).from(turns).where(and(eq(turns.ownerId, ownerId),
    eq(turns.id, turnId), eq(turns.status, "running"), gt(turns.leaseUntil, sql`clock_timestamp()`))) : [];
  const lookup = swapLookup.safeParse(turn?.plan).data;
  const source = lookup && basket.lines.find((line) => line.dishId === lookup.source);
  if (lookup && (!source || basket.version !== lookup.expectedVersion || restaurantId !== basket.restaurantId)) {
    throw new CommerceError("STALE_CART", "Your cart changed. Choose the item to swap again.");
  }
  const sourceDish = source && catalogue.rows.find((row) => row.id === source.dishId);
  // Replacement candidates are checked against the projected cart without the original line.
  const remaining = source ? { ...basket, lines: basket.lines.filter((line) => line !== source) } : basket;
  const menuRestaurant = restaurantId ? catalogue.restaurants.get(restaurantId)?.restaurant : undefined;
  const query = normalizedName(filters.query ?? "");
  const empty = { offers: [] as RankedOffer[], restaurant: menuRestaurant, total: 0, unavailable: [] as UnavailableDish[] };
  if (filters.query && !query) return empty;
  const named = !restaurantId && query
    ? [...catalogue.restaurants.values()].find(({ restaurant }) => normalizedName(restaurant.name) === query)?.restaurant.restaurant_id
    : undefined;
  let sameRestaurantFilters: Filters | null;
  try {
    sameRestaurantFilters = mergeRestrictions(basket.hard, filters);
  } catch {
    sameRestaurantFilters = null;
  }
  const current = sameRestaurantFilters && basket.restaurantId && catalogue.restaurants.has(basket.restaurantId)
    ? assessBasket(profile, { ...remaining, hard: sameRestaurantFilters }, catalogue) : null;
  const ranked: RankedOffer[] = [];
  const unavailable: UnavailableDish[] = [];
  let total = 0;
  for (const row of catalogue.rows) {
    const match = catalogue.restaurants.get(row.restaurantId);
    if (!match || (named && named !== row.restaurantId)) continue;
    const dish = menuDish(row, match.travel);
    if (!dish) continue;
    total++;
    if (source && row.id === source.dishId) continue;
    const same = row.restaurantId === basket.restaurantId;
    const active = same ? sameRestaurantFilters : filters;
    const explainSkip = (code: string, reason: string) => { if (explain) unavailable.push({ dish, code, reason }); };
    if (source && lookup?.lessSpicy && (!sourceDish || dish.spice_level >= sourceDish.spiceLevel)) {
      explainSkip("FILTER_CONFLICT", "Not milder than the dish you are replacing");
      continue;
    }
    const why = active ? unavailableReason(profile, active, match.restaurant, dish) : { code: "FILTER_CONFLICT", reason: "Conflicts with your cart's restrictions" };
    if (why) { explainSkip(why.code, why.reason); continue; }
    if (same && basket.lines.some(line => line.dishId === row.id && line.quantity + (source?.quantity ?? 1) > 50)) {
      explainSkip("QUANTITY_LIMIT", "Would exceed 50 servings of this dish");
      continue;
    }
    if (same && (!current || current.issues.length
      || current.cart.total + dish.price * (source?.quantity ?? 1) > (current.cart.limit_inr ?? Infinity))) {
      explainSkip("BUDGET_EXCEEDED", current?.cart.limit_inr != null && !current.issues.length
        ? `Would take your cart over its ₹${current.cart.limit_inr} budget` : "Your current cart needs attention first");
      continue;
    }
    const offer = { restaurant: match.restaurant, best: dish };
    const tier = queryTier(offer, query, Boolean(restaurantId));
    if (tier === null) continue;
    ranked.push({ offer, exact: tier === 0, tier, gap: preferenceGap(offer, prefer) });
  }
  ranked.sort(compareRanked);
  return { offers: ranked, restaurant: menuRestaurant, total, unavailable };
}

export type Personalization = {
  /** Owner taste from delivered orders; null when memory is off or history is unavailable. */
  taste: Taste | null;
  /** Automatic India-time meal; null when time hints are off or outside the windows. */
  clockMeal: Meal | null;
};

/**
 * Search with the ranking path chosen by the MCP server for the verified principal.
 * Without personalization this is the P07.5 order, plus an explicitly named meal for
 * dish searches. With personalization (signed-in Genie, dish search, a recommendation
 * feature on), offers are scored within relevance groups and reason codes are returned
 * separately for the private result metadata.
 */
function personalOptions(candidates: readonly RankedOffer[], input: z.output<typeof searchInput>, personalization: Personalization) {
  const query = input.filters.query ?? "";
  const named = input.prefer?.meal ?? null;
  const effective = named ?? personalization.clockMeal;
  const dessert = dessertIntent(query) || dessertIntent(input.filters.cuisine) || dessertIntent(input.prefer?.cuisine);
  return {
    taste: personalization.taste, meal: personalization.clockMeal, named,
    demoteDesserts: isBroad(candidates, query) && !dessert && effective !== "snack",
  };
}

export function rankedSearch(db: Database, ownerId: string, input: z.output<typeof searchInput>, personalization?: Personalization) {
  return db.transaction(async (tx) => {
    const { offers } = await findOffers(tx, ownerId, input.filters, { prefer: input.prefer });
    let ordered: Offer[];
    let reasons: Map<string, Reason> | undefined;
    const named = input.prefer?.meal ?? null;
    if (input.group === "dish") {
      // Dish-level discovery: every eligible dish in the city, not one per restaurant.
      // When some dish names contain the query, matches found only through a
      // restaurant or cuisine name are left out.
      const matched = offers.some((entry) => entry.tier <= 1) ? offers.filter((entry) => entry.tier <= 1) : offers;
      if (personalization) {
        const result = personalOrder(matched, personalOptions(matched, input, personalization));
        ordered = result.ordered.map(({ offer }) => offer);
        reasons = result.reasons;
      } else {
        const withMeal = named ? matched.map((entry) => ({ ...entry, meal: fitRank[dishProfile(entry.offer.best.name).fit[named]] })).sort(compareRanked) : matched;
        ordered = diversify(withMeal, { restaurants: true }).map(({ offer }) => offer);
      }
    } else if (personalization) {
      // Restaurant grouping for a customer: the best scored eligible dish per restaurant,
      // restaurants in that order. Same groups, shape, count and offsets as before.
      const scored = personalOrder(offers, { ...personalOptions(offers, input, personalization), diversify: false }).ordered;
      const unique = new Map<string, Offer>();
      for (const { offer } of scored) if (!unique.has(offer.restaurant.restaurant_id)) unique.set(offer.restaurant.restaurant_id, offer);
      ordered = [...unique.values()];
    } else {
      const unique = new Map<string, RankedOffer>();
      for (const offer of offers) {
        if (!unique.has(offer.offer.restaurant.restaurant_id)) unique.set(offer.offer.restaurant.restaurant_id, offer);
      }
      ordered = diversify([...unique.values()]).map(({ offer }) => offer);
    }
    const result = page(ordered, input.limit, input.offset);
    const data = { matches: result.items, next_offset: result.next_offset, matching: ordered.length };
    const shown = reasons && new Map(result.items.flatMap((offer) => {
      const reason = reasons.get(offer.best.dish_id);
      return reason ? [[offer.best.dish_id, reason] as const] : [];
    }));
    return { data, reasons: shown };
  }, readOnly);
}

export async function searchRestaurants(db: Database, ownerId: string, input: z.output<typeof searchInput>) {
  return (await rankedSearch(db, ownerId, input)).data;
}

export function getMenu(db: Database, ownerId: string, input: z.output<typeof menuInput>, turnId?: string) {
  return db.transaction(async (tx) => {
    const { offers, restaurant, total, unavailable } = await findOffers(tx, ownerId, input.filters, {
      restaurantId: input.restaurant_id, turnId, prefer: input.prefer, explain: input.include_unavailable,
    });
    if (!restaurant) throw new CommerceError("NOT_FOUND", "Restaurant is unavailable.");
    const result = page(offers.map(({ offer }) => offer.best), input.limit, input.offset);
    return {
      restaurant, dishes: result.items, next_offset: result.next_offset, total, matching: offers.length,
      ...(input.include_unavailable && { unavailable }),
    };
  }, readOnly);
}
