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

// Canonical bases with a dedicated illustration. Masala Dosa shares the dosa art, as in the approved boards.
const art: Record<string, DishArtSource> = {
  "kadai paneer": { slug: "kadai-paneer", tone: "butter" },
  "mysore masala dosa": { slug: "mysore-masala-dosa", tone: "apricot" },
  "masala dosa": { slug: "mysore-masala-dosa", tone: "apricot" },
  "chole bhature": { slug: "chole-bhature", tone: "mint" },
  "idli sambar": { slug: "idli-sambar", tone: "sky" },
  "lemon rice": { slug: "lemon-rice", tone: "butter" },
  "fruit custard": { slug: "fruit-custard", tone: "lilac" },
};

const tones: ArtTone[] = ["butter", "apricot", "mint", "lilac", "sky"];

function key(name: string) {
  return displayDish(name).base.normalize("NFKC").replace(/\s+/g, " ").toLowerCase();
}

/** The illustration for a dish name, or null when its base has none (use the pastel fallback). */
export function dishArt(name: string): DishArtSource | null {
  return art[key(name)] ?? null;
}

/** A stable pastel for any dish base, so the same dish always gets the same field. */
export function dishTone(name: string): ArtTone {
  const mapped = dishArt(name);
  if (mapped) return mapped.tone;
  let hash = 0;
  for (const char of key(name)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return tones[hash % tones.length];
}
