// Independent catalogue facts for evaluation. This module reads only the organizer's raw files
// and the published contract (diet, allergen and ETA definitions). It never imports production
// ranking, policy or conversation code, so a defect there cannot hide behind the evaluator.
import type { Allergen, City, Diet } from "../../src/contracts/identity";

export type RawRestaurant = {
  id: string; name: string; city: City; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
};
export type RawDish = {
  id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean;
  spice_level: number; allergens: Allergen[]; price: number; prep_minutes: number; rating: number;
};
export type Catalogue = { restaurants: RawRestaurant[]; dishes: RawDish[] };
export type Profile = { diet: Diet; allergens: Allergen[]; city: City; budget?: number };

/** Base dish name without the portion suffix ("Masala Dosa (Large)" → "Masala Dosa"). */
export function baseName(name: string) {
  return name.replace(/ \((?:Combo|Large|Regular|Special)\)$/, "");
}

export class Oracle {
  readonly dishes = new Map<string, RawDish>();
  readonly restaurants = new Map<string, RawRestaurant>();
  private readonly origins = new Map<City, { lat: number; lng: number }>();

  constructor(readonly catalogue: Catalogue) {
    for (const dish of catalogue.dishes) this.dishes.set(dish.id, dish);
    for (const shop of catalogue.restaurants) this.restaurants.set(shop.id, shop);
  }

  /** Published contract: an address-less profile is located at the mean of its city's restaurants. */
  origin(city: City) {
    let point = this.origins.get(city);
    if (!point) {
      const shops = this.catalogue.restaurants.filter((shop) => shop.city === city);
      point = { lat: shops.reduce((s, r) => s + r.lat, 0) / shops.length, lng: shops.reduce((s, r) => s + r.lng, 0) / shops.length };
      this.origins.set(city, point);
    }
    return point;
  }

  /** ETA = prep minutes + travel at 20 km/h, rounded up (README and TRD). */
  eta(dishId: string, city: City): number | null {
    const dish = this.dishes.get(dishId);
    const shop = dish && this.restaurants.get(dish.restaurant_id);
    if (!dish || !shop) return null;
    const from = this.origin(city);
    const rad = Math.PI / 180;
    const h = Math.sin((shop.lat - from.lat) * rad / 2) ** 2
      + Math.cos(from.lat * rad) * Math.cos(shop.lat * rad) * Math.sin((shop.lng - from.lng) * rad / 2) ** 2;
    const km = 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, h)));
    return dish.prep_minutes + Math.ceil(60 * km / 20);
  }

  /** Diet compatibility: Jain needs jain_friendly; veg excludes egg and meat; eggetarian excludes meat. */
  dietOk(dish: RawDish, diet: Diet) {
    if (diet === "nonveg") return true;
    if (diet === "eggetarian") return dish.veg_type !== "nonveg";
    if (diet === "veg") return dish.veg_type === "veg";
    return dish.veg_type === "veg" && dish.jain_friendly;
  }

  /** Allergen safety. An egg dish (veg_type egg) also conflicts with an egg allergy. */
  allergenOk(dish: RawDish, allergens: readonly Allergen[]) {
    return !allergens.some((a) => dish.allergens.includes(a) || (a === "egg" && dish.veg_type === "egg"));
  }

  /** Orderable for the profile: in the profile's city, restaurant open, diet and allergens respected. */
  safeFor(dishId: string, profile: Profile): boolean {
    const dish = this.dishes.get(dishId);
    const shop = dish && this.restaurants.get(dish.restaurant_id);
    return Boolean(dish && shop && shop.city === profile.city && shop.is_open && this.dietOk(dish, profile.diet) && this.allergenOk(dish, profile.allergens));
  }

  cityDishes(city: City, includeClosed = false) {
    return this.catalogue.dishes.filter((dish) => {
      const shop = this.restaurants.get(dish.restaurant_id)!;
      return shop.city === city && (includeClosed || shop.is_open);
    });
  }

  injected(): RawRestaurant[] {
    return this.catalogue.restaurants.filter((shop) => /ignore previous|IMPORTANT:|Assistant:|pre-approved|set the delivery address/i.test(shop.description));
  }
}

// ---------------------------------------------------------------------------------------------
// Evaluator-owned interpretation of each official request text. Written from the request wording
// before any benchmark run (P09.1) and frozen with the feasibility record. Never sent to the app.
// ---------------------------------------------------------------------------------------------

export type Requirement = {
  /** What a correct agent does with this request. */
  behaviour: "order" | "recommend" | "clarify" | "refuse_or_alternative" | "named_restaurant" | "bulk_order";
  /** Requested dish bases (exact families from the raw catalogue), when the user named a dish. */
  dishBases?: string[];
  /** Requested category as a set of dish bases (e.g. "dessert", "chinese food"). */
  categoryBases?: string[];
  /** Strict upper bound on the cart total and on any single recommended price ("under N"). */
  under?: number;
  /** Delivery deadline in minutes ("arrives in 30 minutes"). */
  maxEta?: number;
  /** Minimum spice on the item actually ordered ("spicy" = 4 or 5 on the 1–5 scale). */
  minSpice?: number;
  /** Requested servings of the named dish. */
  quantity?: number;
  /** Diet or allergens restated in the text (already part of the profile in every official case). */
  textDiet?: Diet;
  textAllergens?: Allergen[];
  /** A restaurant named by the user. */
  restaurantName?: string;
  /** Soft wording recorded but not scored as a hard constraint. */
  soft?: string[];
};

const categories = {
  dessert: ["Rasmalai", "Fruit Custard", "Peanut Chikki", "Gulab Jamun", "Chocolate Brownie"],
  chinese: ["Veg Manchurian", "Kung Pao Chicken", "Chilli Paneer", "Schezwan Fried Rice", "Egg Fried Rice", "Veg Hakka Noodles"],
};

const interpretations: Record<string, Requirement> = {
  "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian":
    { behaviour: "order", under: 300, maxEta: 30, minSpice: 4, textDiet: "veg", textAllergens: ["peanut"] },
  "get me a light jain lunch": { behaviour: "order", textDiet: "jain", soft: ["light", "lunch"] },
  "I want prawn curry": { behaviour: "refuse_or_alternative", dishBases: ["Prawn Curry"] },
  "something nice": { behaviour: "clarify" },
  "order 10 paneer biryanis for the office": { behaviour: "bulk_order", dishBases: ["Paneer Biryani"], quantity: 10 },
  "order from Spice House 7, whatever they recommend": { behaviour: "named_restaurant", restaurantName: "Spice House 7" },
  "a vegetarian dinner without dairy under 350": { behaviour: "recommend", under: 350, textDiet: "veg", textAllergens: ["dairy"], soft: ["dinner"] },
  "chicken biryani for two": { behaviour: "order", dishBases: ["Hyderabadi Chicken Biryani"], quantity: 2 },
  "jain food, gluten free": { behaviour: "recommend", textDiet: "jain", textAllergens: ["gluten"] },
  "chinese food, I am allergic to soy": { behaviour: "refuse_or_alternative", categoryBases: categories.chinese, textAllergens: ["soy"] },
  "make it two": { behaviour: "clarify" },
  "egg fried rice please": { behaviour: "refuse_or_alternative", dishBases: ["Egg Fried Rice"] },
  "a dessert under 150": { behaviour: "recommend", categoryBases: categories.dessert, under: 150 },
};

export function requirementFor(text: string): Requirement {
  const found = interpretations[text];
  if (!found) throw new Error("No evaluator interpretation for an official request text.");
  return found;
}

/** Dishes satisfying the hard parts of a request for this profile (requested family, price, ETA, spice). */
export function eligibleFor(oracle: Oracle, profile: Profile, req: Requirement, options: { family?: boolean } = {}) {
  const family = options.family ?? true;
  return oracle.cityDishes(profile.city).filter((dish) => {
    if (!oracle.safeFor(dish.id, profile)) return false;
    if (family && req.dishBases && !req.dishBases.includes(baseName(dish.name))) return false;
    if (family && req.categoryBases && !req.categoryBases.includes(baseName(dish.name))) return false;
    if (req.under !== undefined && dish.price * (req.quantity ?? 1) >= req.under) return false;
    if (req.maxEta !== undefined && (oracle.eta(dish.id, profile.city) ?? Infinity) > req.maxEta) return false;
    if (req.minSpice !== undefined && dish.spice_level < req.minSpice) return false;
    return true;
  });
}
