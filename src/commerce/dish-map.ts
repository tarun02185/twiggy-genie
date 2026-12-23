// Fixed catalogue knowledge for recommendations (P07.6 design, section 5).
// The v1 data has no meal or family labels; this table makes scoring repeatable.
// Family tags and meal fit never decide diet, allergens or availability.

export const meals = ["breakfast", "lunch", "snack", "dinner"] as const;
export type Meal = (typeof meals)[number];
/** H, M and L meal fit. */
export type Fit = "H" | "M" | "L";
export const fitValue: Record<Fit, number> = { H: 1, M: 0.75, L: 0.5 };
export const fitRank: Record<Fit, number> = { H: 0, M: 1, L: 2 };

export type DishProfile = {
  /** Canonical base key, lower case, e.g. "mysore masala dosa". */
  base: string;
  /** Display name of the base, e.g. "Mysore Masala Dosa". */
  label: string;
  families: readonly string[];
  fit: Record<Meal, Fit>;
  dessert: boolean;
  /** False for a base missing from the reference table; flagged for mapping review. */
  mapped: boolean;
};

// name | family tags | breakfast lunch snack dinner
const table = `
Aloo Paratha|flatbread|HMMM
Bhel Puri|chaat|LMHM
Butter Chicken|chicken,curry|LHLH
Chettinad Chicken|chicken,curry|LHLH
Chicken Kathi Roll|chicken,roll|LHHM
Chilli Paneer|paneer,stir-fry|LHHH
Chocolate Brownie|dessert,baked|LMHM
Chole Bhature|flatbread,chickpea|HHMM
Crab Masala|seafood,curry|LHLH
Dabeli|bread-snack|MMHM
Dal Makhani|lentil,curry|LHLH
Egg Biryani|biryani,egg,rice|LHLH
Egg Fried Rice|fried-rice,egg,rice|LHMH
Fish Fry|seafood,fried|LHMH
Fruit Custard|dessert,pudding|MMHM
Grilled Chicken Bowl|chicken,bowl|MHMH
Gulab Jamun|dessert,mithai|LMMH
Hyderabadi Chicken Biryani|biryani,chicken,rice|LHLH
Idli Sambar|idli,tiffin|HMHM
Jeera Rice|rice|LHLH
Kadai Paneer|paneer,curry|LHMH
Kung Pao Chicken|chicken,stir-fry|LHMH
Lemon Rice|rice|MHMM
Masala Dosa|dosa,tiffin|HMMM
Medu Vada|vada,tiffin,fried|HMHM
Millet Khichdi|khichdi,bowl|MHLH
Mutton Biryani|biryani,mutton,rice|LHLH
Mysore Masala Dosa|dosa,tiffin|HMMM
Paneer Biryani|biryani,paneer,rice|LHLH
Paneer Butter Masala|paneer,curry|LHLH
Paneer Tikka Salad|paneer,salad|MHMH
Pani Puri|chaat|LMHM
Pav Bhaji|bread-snack,pav|LHHH
Peanut Chikki|dessert,mithai|MLHL
Prawn Curry|seafood,curry|LHLH
Quinoa Salad|salad,bowl|MHMH
Rasmalai|dessert,mithai|LMMH
Rava Upma|upma,tiffin|HMHL
Rogan Josh|mutton,curry|LHLH
Schezwan Fried Rice|fried-rice,rice|LHMH
Sprouts Chaat|chaat,salad|MMHM
Vada Pav|bread-snack,pav,vada|MMHM
Veg Dum Biryani|biryani,rice|LHLH
Veg Hakka Noodles|noodles,stir-fry|LHMH
Veg Manchurian|stir-fry|LHHH
Veg Thali|thali|LHLH`;

function key(text: string) {
  return text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

export const dishTable: readonly DishProfile[] = table.trim().split("\n").map((line) => {
  const [label, tags, labels] = line.split("|");
  const families = tags.split(",");
  const [breakfast, lunch, snack, dinner] = labels.split("") as Fit[];
  return { base: key(label), label, families, fit: { breakfast, lunch, snack, dinner }, dessert: families.includes("dessert"), mapped: true };
});

const byBase = new Map(dishTable.map((row) => [row.base, row]));
/** Every family tag in the table, for validating explanation evidence. */
export const familyTags: ReadonlySet<string> = new Set(dishTable.flatMap((row) => row.families));

/** Strip one trailing size or variant suffix, then fold the coastal thali into Veg Thali. */
export function canonicalBase(name: string): string {
  let base = key(name).replace(/\s*\((?:regular|large|special|combo)\)$/, "");
  if (base === "veg thali (coastal)") base = "veg thali";
  return base;
}

/** The reference row for a dish name. An unknown base gets its own coordinates and medium meal fit. */
export function dishProfile(name: string): DishProfile {
  const base = canonicalBase(name);
  return byBase.get(base) ?? {
    base, label: name.trim(), families: ["unmapped:" + base], fit: { breakfast: "M", lunch: "M", snack: "M", dinner: "M" }, dessert: false, mapped: false,
  };
}

export function isKnownBase(base: string) {
  return byBase.has(base);
}

export function baseLabel(base: string) {
  return byBase.get(base)?.label;
}

/** Automatic meal context in Asia/Kolkata for a server time, or null outside the windows. */
export function mealAt(now: Date): Meal | null {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  if (hour >= 10 && hour < 12) return "breakfast";
  if (hour >= 12 && hour < 16) return "lunch";
  if (hour >= 16 && hour < 19) return "snack";
  if (hour >= 19 && hour < 23) return "dinner";
  return null;
}

/** Explicit dessert discovery in a query or cuisine field: a dessert category, cuisine or named sweet. */
export function dessertIntent(text: string | undefined): boolean {
  if (!text) return false;
  const clean = key(text);
  if (/\b(?:desserts?|sweets?|sweet dish(?:es)?|mithai|mithais)\b/.test(clean)) return true;
  return dishTable.some((row) => row.dessert && clean.includes(row.base));
}
