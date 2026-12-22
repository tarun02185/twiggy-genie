import { z } from "zod";

export const cities = ["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"] as const;
export const diets = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const allergens = ["peanut", "tree_nut", "dairy", "egg", "gluten", "soy", "shellfish"] as const;

export const citySchema = z.enum(cities);
export const dietSchema = z.enum(diets);
export const allergenSchema = z.enum(allergens);
export const budgetSchema = z.number().int().min(0).max(10_000_000);

export type City = z.infer<typeof citySchema>;
export type Diet = z.infer<typeof dietSchema>;
export type Allergen = z.infer<typeof allergenSchema>;

const aliases = new Map<string, Allergen>([
  ["peanuts", "peanut"], ["tree_nuts", "tree_nut"], ["milk", "dairy"], ["eggs", "egg"],
]);

const declaredAllergen = z.string().max(80).transform((input) => {
  const normalized = input.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return aliases.get(normalized) ?? normalized;
}).pipe(allergenSchema);

const restrictions = {
  city: citySchema,
  diet: dietSchema,
  allergens: z.array(declaredAllergen).max(50).transform((values) => [...new Set(values)].sort()),
};

export const evaluationProfileInput = z.strictObject({
  ...restrictions,
  budget: budgetSchema.optional(),
});

export const profileInput = z.strictObject({
  ...restrictions,
  address: z.string().trim().min(1).max(240),
  budget: budgetSchema.nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  revision: z.number().int().min(0).max(2_147_483_647).optional(),
}).refine((profile) => (profile.lat == null) === (profile.lng == null), {
  path: ["lat"],
  message: "Enter both coordinates or leave both blank.",
});

export type EvaluationProfileInput = z.infer<typeof evaluationProfileInput>;
export type ProfileInput = z.infer<typeof profileInput>;

const emailPassword = {
  email: z.string().trim().pipe(z.email().max(254)),
  password: z.string().min(8).max(128),
};

export const signInInput = z.strictObject(emailPassword);

export const signUpInput = z.strictObject({
  ...emailPassword,
  name: z.string().trim().min(1).max(120),
});

export type BrowserProfile = {
  city: City;
  diet: Diet;
  allergens: Allergen[];
  address: string;
  budget: number | null;
  lat: number | null;
  lng: number | null;
  revision: number;
};
