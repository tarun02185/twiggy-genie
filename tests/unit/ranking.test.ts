import { describe, expect, it } from "vitest";
import type { Offer } from "../../src/contracts/discovery";
import { baseDishName, compareRanked, diversify, preferenceGap, queryTier, unmetPreferences, type RankedOffer } from "../../src/commerce/ranking";

let next = 1;
function offer(name: string, spice: number, rating: number, restaurant = "Test Kitchen " + next, extra: Partial<Offer["best"]> = {}): Offer {
  const id = String(next++).padStart(4, "0");
  return {
    restaurant: { restaurant_id: "R" + id.slice(1), name: restaurant, city: "Mumbai", cuisine: "Healthy", rating: 4, is_open: true, price_band: 2 },
    best: { dish_id: "D" + id, name, veg_type: "veg", jain_friendly: true, spice_level: spice, allergens: [], price: 270, prep_minutes: 15, rating, eta: 25, ...extra },
  };
}
const rank = (offers: Offer[], prefer?: Parameters<typeof preferenceGap>[1], query = ""): RankedOffer[] =>
  offers.map((entry) => ({ offer: entry, exact: false, tier: queryTier(entry, query, false) ?? 9, gap: preferenceGap(entry, prefer) })).sort(compareRanked);

describe("preference-aware ranking", () => {
  it("ranks the closest spice match above much higher rated milder dishes", () => {
    const mild = offer("Millet Khichdi (Combo)", 1, 4.8);
    const plain = offer("Idli Sambar (Large)", 0, 4.6);
    const chaat = offer("Sprouts Chaat (Regular)", 3, 4.0);
    const other = offer("Sprouts Chaat (Combo)", 3, 3.5);
    const ranked = rank([mild, plain, chaat, other], { min_spice: 4 }).map((entry) => entry.offer.best.dish_id);
    expect(ranked.slice(0, 2)).toEqual([chaat.best.dish_id, other.best.dish_id]);
    expect(ranked.at(-1)).toBe(plain.best.dish_id);
  });

  it("uses rating, then ETA, price and ID only to break ties between equally close matches", () => {
    const slow = offer("Dosa", 4, 4.5, "A", { eta: 40 });
    const fast = offer("Dosa", 4, 4.5, "B", { eta: 20 });
    const better = offer("Dosa", 4, 4.7, "C", { eta: 50 });
    expect(rank([slow, fast, better], { min_spice: 4 }).map((entry) => entry.offer.best.dish_id))
      .toEqual([better.best.dish_id, fast.best.dish_id, slow.best.dish_id]);
  });

  it("reports which soft preference an alternative misses", () => {
    expect(unmetPreferences(offer("Khichdi", 1, 4), { min_spice: 4 })).toEqual(["spice"]);
    expect(unmetPreferences(offer("Vindaloo", 5, 4), { min_spice: 4 })).toEqual([]);
    expect(unmetPreferences(offer("Vindaloo", 5, 4), { max_spice: 2 })).toEqual(["spice"]);
  });

  it("prefers a query found in the dish name over one found only in the restaurant name", () => {
    const named = offer("Millet Khichdi", 1, 4.9, "Dosa Point 38");
    const dosa = offer("Masala Dosa", 2, 3.9, "Garden Kitchen");
    expect(queryTier(named, "dosa", false)).toBe(2);
    expect(queryTier(dosa, "dosa", false)).toBe(1);
    expect(rank([named, dosa], undefined, "dosa")[0].offer.best.dish_id).toBe(dosa.best.dish_id);
    expect(queryTier(named, "dosa", true)).toBeNull();
  });

  it("defers repeated dishes within an equally good group without dropping them", () => {
    const a = offer("Millet Khichdi (Combo)", 1, 4.8, "Dragon Point 62");
    const b = offer("Millet Khichdi (Combo)", 1, 4.6, "Dosa Point 38");
    const c = offer("Idli Sambar (Large)", 1, 4.0, "Dosa Junction 98");
    const spicier = offer("Millet Khichdi (Special)", 3, 4.0, "Urban Kitchen 14");
    const ordered = diversify(rank([a, b, c, spicier], { min_spice: 4 })).map((entry) => entry.offer.best.dish_id);
    // The spicier variant already showed "millet khichdi", so the next two variants defer behind Idli Sambar.
    expect(ordered).toEqual([spicier.best.dish_id, c.best.dish_id, a.best.dish_id, b.best.dish_id]);
    expect(diversify(rank([a, b, c])).map((entry) => entry.offer.best.dish_id)).toEqual([a.best.dish_id, c.best.dish_id, b.best.dish_id]);
    expect(baseDishName("Millet Khichdi (Combo)")).toBe("millet khichdi");
  });

  it("deals equal matches round-robin across restaurants without lifting any above a closer match", () => {
    const at = (restaurant: string, name: string, spice: number, rating: number) => {
      const entry = offer(name, spice, rating);
      entry.restaurant = { ...entry.restaurant, restaurant_id: restaurant };
      return entry;
    };
    const a1 = at("R101", "Masala Dosa", 4, 4.9);
    const a2 = at("R101", "Mysore Masala Dosa", 4, 4.8);
    const a3 = at("R101", "Rava Dosa", 4, 4.7);
    const b1 = at("R102", "Paper Dosa", 4, 4.1);
    const c1 = at("R103", "Onion Dosa", 4, 3.9);
    const b2 = at("R102", "Set Dosa", 4, 3.5);
    const mild = at("R104", "Plain Dosa", 1, 5);
    const ordered = diversify(rank([a1, a2, a3, b1, c1, b2, mild], { min_spice: 4 }), { restaurants: true }).map((entry) => entry.offer.best.dish_id);
    expect(ordered).toEqual([a1, b1, c1, a2, b2, a3, mild].map((entry) => entry.best.dish_id));
    // Without the option the order is rating order, as before.
    expect(diversify(rank([a1, a2, b1], { min_spice: 4 })).map((entry) => entry.offer.best.dish_id)).toEqual([a1, a2, b1].map((entry) => entry.best.dish_id));
  });
});
