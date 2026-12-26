// P08 display helpers for dish names and decorative art. Art carries no ingredient,
// diet or allergen meaning; every interaction still uses the exact offer ID.

const variantSuffix = /\s*\((regular|large|special|combo|coastal)\)\s*$/i;

/** Split a catalogue name into its display base and visible variant, e.g. "Masala Dosa (Large)". */
export function displayDish(name: string): { base: string; variant: string | null } {
  const match = variantSuffix.exec(name);
  if (!match) return { base: name.trim(), variant: null };
  const variant = match[1];
  return { base: name.slice(0, match.index).trim(), variant: variant[0].toUpperCase() + variant.slice(1).toLowerCase() };
}

export type ArtTone = "butter" | "apricot" | "mint" | "lilac" | "sky";
export type DishArtSource = { slug: string; tone: ArtTone };

// Only these display bases have local assets. Keep the recommendation table out of the client.
const art: Record<string, ArtTone> = {
  "aloo paratha": "mint",
  "bhel puri": "sky",
  "butter chicken": "butter",
  "chettinad chicken": "apricot",
  "chicken kathi roll": "mint",
  "chilli paneer": "sky",
  "chocolate brownie": "apricot",
  "chole bhature": "mint",
  "crab masala": "sky",
  dabeli: "butter",
  "dal makhani": "mint",
  "egg biryani": "apricot",
  "egg fried rice": "mint",
  "fish fry": "butter",
  "fruit custard": "lilac",
  "grilled chicken bowl": "apricot",
  "gulab jamun": "lilac",
  "hyderabadi chicken biryani": "butter",
  "idli sambar": "sky",
  "jeera rice": "mint",
  "kadai paneer": "butter",
  "kung pao chicken": "apricot",
  "lemon rice": "butter",
  "masala dosa": "apricot",
  "medu vada": "mint",
  "millet khichdi": "sky",
  "mutton biryani": "mint",
  "mysore masala dosa": "apricot",
  "paneer biryani": "lilac",
  "paneer butter masala": "mint",
  "paneer tikka salad": "butter",
  "pani puri": "mint",
  "pav bhaji": "apricot",
  "peanut chikki": "lilac",
  "prawn curry": "mint",
  "quinoa salad": "apricot",
  rasmalai: "lilac",
  "rava upma": "butter",
  "rogan josh": "sky",
  "schezwan fried rice": "butter",
  "sprouts chaat": "sky",
  "vada pav": "mint",
  "veg dum biryani": "sky",
  "veg hakka noodles": "lilac",
  "veg manchurian": "mint",
  "veg thali": "apricot",
};

const tones: ArtTone[] = ["butter", "apricot", "mint", "lilac", "sky"];

function key(name: string) {
  // A size may follow the coastal qualifier. Keep both visible in displayDish.
  const normalized = name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const base = normalized.replace(/\s*\((regular|large|special|combo)\)$/, "");
  return base === "veg thali (coastal)" ? "veg thali" : base;
}

/** The illustration for a dish name, or null when its base has none (use the pastel fallback). */
export function dishArt(name: string): DishArtSource | null {
  const base = key(name);
  return Object.hasOwn(art, base) ? { slug: base.replaceAll(" ", "-"), tone: art[base] } : null;
}

/** A stable pastel for any dish base, so the same dish always gets the same field. */
export function dishTone(name: string): ArtTone {
  const mapped = dishArt(name);
  if (mapped) return mapped.tone;
  let hash = 0;
  for (const char of key(name)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return tones[hash % tones.length];
}
