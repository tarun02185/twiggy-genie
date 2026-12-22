import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parse } from "csv-parse/sync";
import { z } from "zod";
import { allergenSchema, citySchema } from "../../src/contracts/identity";

const restaurantInput = z.strictObject({
  id: z.string().regex(/^R[0-9]{3}$/),
  name: z.string().min(1),
  city: citySchema,
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

const dishInput = z.strictObject({
  id: z.string().regex(/^D[0-9]{4}$/),
  restaurant_id: restaurantInput.shape.id,
  name: z.string().min(1),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(allergenSchema),
  price: z.number().int().positive().max(10_000_000),
  prep_minutes: z.number().int().min(1).max(240),
  rating: restaurantInput.shape.rating,
}).refine((dish) => !dish.jain_friendly || dish.veg_type === "veg");

const manifest = {
  "restaurants.json": "4b5456c2fc5d90e8f641a93bf0ed376503597e3eab25f3b7b5b1142235eaed08",
  "dishes.json": "c83e1dea36bc499cc46e5b01205694a7c3315d16720ab6caea08b3ed15b15c23",
  "intents.json": "9135aee90a94cc974c912253203610d96d07e3c94f9afa4b1b42bd012df0a2bc",
};

export function digestCatalogue(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

async function readCanonical(directory: string, filename: keyof typeof manifest): Promise<unknown> {
  const bytes = await readFile(resolve(directory, filename));
  if (digestCatalogue(bytes) !== manifest[filename]) {
    throw new Error(`Manifest mismatch for ${filename}.`);
  }
  return JSON.parse(bytes.toString("utf8")) as unknown;
}

function numberField(value: string): number {
  if (!/^-?\d+(\.\d+)?$/.test(value)) throw new Error("Invalid CSV number.");
  return Number(value);
}

function booleanField(value: string): boolean {
  if (value === "True") return true;
  if (value === "False") return false;
  throw new Error("Invalid CSV boolean.");
}

function verifyCsv<T>(name: string, csv: string, expected: T[], schema: z.ZodType<T>, keys: string[], cast: (row: Record<string, string>) => unknown) {
  const rows: Record<string, string>[] = parse(csv, {
    columns: (header: string[]) => {
      if (header.length !== keys.length || new Set(header).size !== keys.length || !keys.every((key) => header.includes(key))) {
        throw new Error(`Unexpected columns in ${name}.`);
      }
      return header;
    },
  });
  if (rows.length !== expected.length) throw new Error(`Row count mismatch in ${name}.`);
  for (const [index, raw] of rows.entries()) {
    const row = schema.safeParse(cast(raw));
    if (!row.success || JSON.stringify(row.data) !== JSON.stringify(expected[index])) {
      throw new Error(`JSON and CSV differ in ${name} at record ${index + 1}.`);
    }
  }
}

export async function loadCatalogue(directory: string) {
  const [rawRestaurants, rawDishes, rawIntents, restaurantCsv, dishCsv] = await Promise.all([
    readCanonical(directory, "restaurants.json"),
    readCanonical(directory, "dishes.json"),
    readCanonical(directory, "intents.json"),
    readFile(resolve(directory, "restaurants.csv"), "utf8"),
    readFile(resolve(directory, "dishes.csv"), "utf8"),
  ]);
  const restaurants = z.array(restaurantInput).length(120).parse(rawRestaurants);
  const dishes = z.array(dishInput).length(3_000).parse(rawDishes);
  const intentCount = z.array(z.unknown()).length(40).parse(rawIntents).length;

  verifyCsv("restaurants.csv", restaurantCsv, restaurants, restaurantInput, Object.keys(restaurantInput.shape), (row) => ({
    ...row,
    lat: numberField(row.lat),
    lng: numberField(row.lng),
    rating: numberField(row.rating),
    is_open: booleanField(row.is_open),
    price_band: numberField(row.price_band),
  }));
  verifyCsv("dishes.csv", dishCsv, dishes, dishInput, Object.keys(dishInput.shape), (row) => ({
    ...row,
    jain_friendly: booleanField(row.jain_friendly),
    spice_level: numberField(row.spice_level),
    allergens: row.allergens === "" ? [] : row.allergens.split(";"),
    price: numberField(row.price),
    prep_minutes: numberField(row.prep_minutes),
    rating: numberField(row.rating),
  }));

  const restaurantIds = new Set(restaurants.map((row) => row.id));
  const counts = new Map<string, number>();
  for (const dish of dishes) counts.set(dish.restaurant_id, (counts.get(dish.restaurant_id) ?? 0) + 1);
  if (
    restaurantIds.size !== restaurants.length ||
    new Set(dishes.map((row) => row.id)).size !== dishes.length ||
    counts.size !== restaurantIds.size ||
    [...restaurantIds].some((id) => counts.get(id) !== 25)
  ) {
    throw new Error("Catalogue contains duplicate IDs, orphaned offers, or incomplete menus.");
  }

  return { restaurants, dishes, intentCount };
}
