import { z } from "zod";
import { allergenSchema, budgetSchema, citySchema, dietSchema } from "./identity";

export const restaurantIdSchema = z.string().regex(/^R[0-9]{3}$/);
export const dishIdSchema = z.string().regex(/^D[0-9]{4}$/);
const rating = z.number().min(0).max(5);
const spice = z.number().int().min(0).max(5);
const eta = z.number().int().positive();
const count = z.number().int().nonnegative();

export const filtersSchema = z.strictObject({
  query: z.string().trim().min(1).max(100).optional(),
  cuisine: z.string().trim().min(1).max(40).optional(),
  diet: dietSchema.optional(),
  avoid: z.array(allergenSchema).max(50).optional(),
  max_price: budgetSchema.optional(),
  max_total: budgetSchema.optional(),
  min_rating: rating.optional(),
  min_dish_rating: rating.optional(),
  max_eta: z.number().int().min(1).max(240).optional(),
  min_spice: spice.optional(),
  max_spice: spice.optional(),
});

// Soft preferences rank eligible offers. They never filter or relax a hard rule.
export const preferencesSchema = z.strictObject({
  min_spice: spice.optional(),
  max_spice: spice.optional(),
  cuisine: z.string().trim().min(1).max(40).optional(),
});

// Search only: an explicitly named meal orders otherwise comparable dish matches
// (high, then medium, then low fit). It never filters, widens eligibility or
// enables personalization. Menus and write tools do not accept it.
export const mealSchema = z.enum(["breakfast", "lunch", "snack", "dinner"]);
export const searchPreferencesSchema = preferencesSchema.extend({ meal: mealSchema.optional() });

const page = {
  filters: filtersSchema.default({}),
  prefer: preferencesSchema.optional(),
  limit: z.number().int().min(1).max(25).default(10),
  offset: count.default(0),
};

// "restaurant" (default) returns the best dish of each restaurant. "dish" returns every
// eligible dish across restaurants, ranked, with restaurant variety among equal matches.
export const searchInput = z.strictObject({ ...page, prefer: searchPreferencesSchema.optional(), group: z.enum(["restaurant", "dish"]).optional() });
export const menuInput = z.strictObject({ restaurant_id: restaurantIdSchema, ...page, include_unavailable: z.boolean().optional() });
export const viewInput = z.strictObject({});

export const restaurantSchema = z.strictObject({
  restaurant_id: restaurantIdSchema,
  name: z.string(),
  city: citySchema,
  cuisine: z.string(),
  rating,
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

export const dishSchema = z.strictObject({
  dish_id: dishIdSchema,
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: spice,
  allergens: z.array(allergenSchema),
  price: count,
  prep_minutes: z.number().int().min(1).max(240),
  rating,
  eta,
});

export const offerSchema = z.strictObject({ restaurant: restaurantSchema, best: dishSchema });
const searchData = z.strictObject({ matches: z.array(offerSchema), next_offset: count.nullable(), matching: count.optional() });
export const unavailableDishSchema = z.strictObject({ dish: dishSchema, code: z.string(), reason: z.string() });
const menuData = z.strictObject({
  restaurant: restaurantSchema, dishes: z.array(dishSchema), next_offset: count.nullable(),
  total: count.optional(), matching: count.optional(), unavailable: z.array(unavailableDishSchema).optional(),
});
export const cartSchema = z.strictObject({
  version: count,
  restaurant_id: restaurantIdSchema.nullable(),
  items: z.array(z.strictObject({
    dish_id: dishIdSchema, name: z.string(), quantity: z.number().int().min(1).max(50),
    unit_price: count, subtotal: count,
  })),
  total: count,
  eta: eta.nullable(),
  limit_inr: budgetSchema.nullable(),
  blocked: z.array(z.string()),
});

export const toolErrorSchema = z.strictObject({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export function envelope<S extends z.ZodType>(data: S) {
  return z.strictObject({ ok: z.boolean(), data: data.optional(), error: toolErrorSchema.optional() })
    .refine((value) => value.ok
      ? value.data !== undefined && value.error === undefined
      : value.error !== undefined && value.data === undefined);
}

export const discoveryTools = {
  search_restaurants: { input: searchInput, output: envelope(searchData) },
  get_menu: { input: menuInput, output: envelope(menuData) },
  view_cart: { input: viewInput, output: envelope(cartSchema) },
};

export type DiscoveryTool = keyof typeof discoveryTools;
export type Filters = z.output<typeof filtersSchema>;
export type Offer = z.output<typeof offerSchema>;
export type Restaurant = z.output<typeof restaurantSchema>;
export type Dish = z.output<typeof dishSchema>;
export type Cart = z.output<typeof cartSchema>;
export type Preferences = z.output<typeof preferencesSchema>;
export type SearchPreferences = z.output<typeof searchPreferencesSchema>;
export type UnavailableDish = z.output<typeof unavailableDishSchema>;
