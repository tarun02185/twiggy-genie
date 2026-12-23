import { describe, expect, it } from "vitest";
import { canonicalBase, dessertIntent, dishProfile, dishTable, familyTags, mealAt, meals } from "../../src/commerce/dish-map";
import { inverseScale, personalOrder, ratingValue, scoreGroup } from "../../src/commerce/recommend";
import type { RankedOffer } from "../../src/commerce/ranking";
import type { Offer } from "../../src/contracts/discovery";
import type { DeliveredOrder } from "../../src/memory/history";
import { buildTaste, recencyWeight, topRepeats, usualDish, type Taste } from "../../src/memory/taste";

type Spec = { id: string; name: string; restaurant: string; rid: string; cuisine: string; price: number; eta: number; dish: number; rest: number; spice?: number };
function offer(spec: Spec): Offer {
  return {
    restaurant: { restaurant_id: spec.rid, name: spec.restaurant, city: "Bengaluru", cuisine: spec.cuisine, rating: spec.rest, is_open: true, price_band: 2 },
    best: { dish_id: spec.id, name: spec.name, veg_type: "veg", jain_friendly: false, spice_level: spec.spice ?? 4, allergens: [], price: spec.price, prep_minutes: 10, rating: spec.dish, eta: spec.eta },
  };
}
const ranked = (offers: Offer[]): RankedOffer[] => offers.map((entry) => ({ offer: entry, exact: false, tier: 1, gap: 0 }));

// The four offers of the design's section 6 worked comparison (seeded catalogue values).
const D2114 = offer({ id: "D2114", name: "Mysore Masala Dosa (Regular)", restaurant: "Sweet Corner 85", rid: "R085", cuisine: "South Indian", price: 272, eta: 19, dish: 4.7, rest: 4.6 });
const D1815 = offer({ id: "D1815", name: "Kadai Paneer (Regular)", restaurant: "Tadka Cafe 73", rid: "R073", cuisine: "North Indian", price: 272, eta: 27, dish: 4.5, rest: 4.6 });
const D0618 = offer({ id: "D0618", name: "Kadai Paneer (Regular)", restaurant: "Dosa Co 25", rid: "R025", cuisine: "North Indian", price: 272, eta: 27, dish: 3.2, rest: 3.6 });
const D2421 = offer({ id: "D2421", name: "Chole Bhature (Special)", restaurant: "Dosa Junction 97", rid: "R097", cuisine: "North Indian", price: 286, eta: 24, dish: 4.1, rest: 3.8 });
const group = [D2114, D1815, D0618, D2421];
const delivery = (age: number, lines: DeliveredOrder["lines"], restaurantId = "R073", cuisine = "North Indian"): DeliveredOrder =>
  ({ orderId: "o" + age + lines.map((line) => line.dishId).join(""), restaurantId, cuisine, ageDays: age, lines });
const kadai = { dishId: "D1815", name: "Kadai Paneer (Regular)", spice: 4 };

// Independent reference values from the approved design (not computed by the scorer).
const reference = {
  none: [0.607167, 0.5605, 0.388, 0.4825],
  one: [0.555972, 0.63375, 0.473333, 0.485417],
  five: [0.453583, 0.780250, 0.644, 0.49125],
};

describe("meal clock (R08)", () => {
  // India is UTC+05:30 with no daylight saving.
  const at = (hhmm: string) => mealAt(new Date(`2026-12-23T${hhmm}:00+05:30`));
  it.each([
    ["09:59", null], ["10:00", "breakfast"], ["11:59", "breakfast"], ["12:00", "lunch"], ["15:59", "lunch"], ["16:00", "snack"],
    ["18:59", "snack"], ["19:00", "dinner"], ["22:59", "dinner"], ["23:00", null], ["00:00", null], ["01:59", null], ["23:30", null],
  ])("%s → %s", (time, expected) => expect(at(time)).toBe(expected));
  it("uses Asia/Kolkata regardless of the host zone", () => {
    expect(mealAt(new Date("2026-12-23T07:30:00Z"))).toBe("lunch"); // 13:00 IST
    expect(mealAt(new Date("2026-12-23T11:30:00Z"))).toBe("snack"); // 17:00 IST
  });
});

describe("catalogue mapping (R10)", () => {
  it("has the 46 reference rows with families and four valid labels", () => {
    expect(dishTable).toHaveLength(46);
    expect(new Set(dishTable.map((row) => row.base)).size).toBe(46);
    for (const row of dishTable) {
      expect(row.families.length).toBeGreaterThan(0);
      for (const meal of meals) expect(["H", "M", "L"]).toContain(row.fit[meal]);
    }
    expect(dishTable.filter((row) => row.dessert).map((row) => row.label).sort())
      .toEqual(["Chocolate Brownie", "Fruit Custard", "Gulab Jamun", "Peanut Chikki", "Rasmalai"]);
    expect(familyTags.has("dessert")).toBe(true);
  });
  it("strips one variant suffix and folds stacked coastal thali names", () => {
    for (const name of ["Veg Thali (Coastal)", "Veg Thali (Coastal) (Combo)", "Veg Thali (Coastal) (Large)", "veg  thali (coastal) (regular)", "Veg Thali (Coastal) (Special)"]) {
      expect(dishProfile(name)).toMatchObject({ base: "veg thali", mapped: true });
    }
    expect(canonicalBase("Millet Khichdi (Combo)")).toBe("millet khichdi");
    expect(dishProfile("Masala Dosa (Large)").base).not.toBe(dishProfile("Mysore Masala Dosa").base);
    expect(dishProfile("Masala Dosa").families).toEqual(dishProfile("Mysore Masala Dosa").families);
  });
  it("gives an unknown base its own coordinates and medium meal fit", () => {
    expect(dishProfile("Saffron Phirni (Large)")).toMatchObject({ base: "saffron phirni", families: ["unmapped:saffron phirni"], dessert: false, mapped: false,
      fit: { breakfast: "M", lunch: "M", snack: "M", dinner: "M" } });
  });
  it("recognises explicit dessert intent", () => {
    expect(dessertIntent("desserts")).toBe(true);
    expect(dessertIntent("something sweet")).toBe(true);
    expect(dessertIntent("Rasmalai")).toBe(true);
    expect(dessertIntent("Desserts")).toBe(true);
    expect(dessertIntent("dosa")).toBe(false);
    expect(dessertIntent(undefined)).toBe(false);
  });
});

describe("history weighting (R04, R06)", () => {
  it("halves the weight every 30 days", () => {
    expect(recencyWeight(0)).toBe(1);
    expect(recencyWeight(30)).toBeCloseTo(0.5, 12);
    expect(recencyWeight(60)).toBeCloseTo(0.25, 12);
  });
  it("counts ten portions once and splits an order equally between distinct bases", () => {
    const tenPortions = buildTaste([delivery(0, [kadai])]);
    const twoVariants = buildTaste([delivery(0, [kadai, { dishId: "D1816", name: "Kadai Paneer (Large)", spice: 4 }])]);
    expect(twoVariants.vector).toEqual(tenPortions.vector);
    const mixed = buildTaste([delivery(0, [kadai, { dishId: "D1801", name: "Masala Dosa (Regular)", spice: 2 }], "R073", "North Indian")]);
    expect(mixed.vector.get("base:kadai paneer")).toBeCloseTo(0.5, 12);
    expect(mixed.vector.get("base:masala dosa")).toBeCloseTo(0.5, 12);
    expect(mixed.reorder.get("D1815")).toMatchObject({ count: 1, latest: true });
  });
  it("weights an order 30 days old at half of a fresh order", () => {
    const fresh = { dishId: "D2114", name: "Mysore Masala Dosa (Regular)", spice: 0 };
    const taste = buildTaste([delivery(0, [fresh], "R085", "South Indian"), delivery(30, [{ ...kadai, spice: 3 }])]);
    // (1 × 0 + 0.5 × 3) / 1.5 = 1
    expect(taste.spiceMean).toBeCloseTo(1, 12);
    expect(taste.familiarity.get("R085")).toBeCloseTo(2 / 3, 12);
    expect(taste.familiarity.get("R073")).toBeCloseTo(1 / 3, 12);
  });
  it("learns spice from savoury bases only", () => {
    const rasmalai = (n: number) => delivery(n, [{ dishId: "D0901", name: "Rasmalai (Regular)", spice: 0 }], "R009", "Desserts");
    const dosa = (n: number) => delivery(n, [{ dishId: "D2114", name: "Mysore Masala Dosa (Regular)", spice: 4 }], "R085", "South Indian");
    const taste = buildTaste([rasmalai(0), dosa(0), rasmalai(0), dosa(0)]);
    expect(taste.spiceMean).toBe(4);
    expect(taste.spiceOrders).toBe(2);
    expect(Math.min(taste.spiceOrders / 5, 1)).toBe(0.4);
    const dessertOnly = buildTaste([rasmalai(0), rasmalai(1)]);
    expect(dessertOnly.spiceMean).toBeNull();
    expect(dessertOnly.spiceOrders).toBe(0);
    // Dessert candidates in a mixed group get the savoury mean: they can never win a spice explanation.
    const dessert = offer({ id: "D0901", name: "Rasmalai (Regular)", restaurant: "Sweet Spot 9", rid: "R009", cuisine: "Desserts", price: 272, eta: 19, dish: 4.7, rest: 4.6, spice: 0 });
    const mild = offer({ ...{ id: "D0002", name: "Idli Sambar (Regular)", restaurant: "A", rid: "R002", cuisine: "South Indian" }, price: 272, eta: 19, dish: 4.7, rest: 4.6, spice: 1 });
    const scored = scoreGroup([dessert, D2114, mild], { taste, meal: null });
    expect(scored[0].values.spice).toBeCloseTo((scored[1].values.spice! + scored[2].values.spice!) / 2, 12);
    expect(scored[0].reason?.code).not.toBe("spice");
  });
  it("finds a unique usual and reports tied favourites", () => {
    const dosa = { dishId: "D2114", name: "Mysore Masala Dosa (Regular)", spice: 4 };
    expect(usualDish(buildTaste([delivery(0, [kadai]), delivery(1, [kadai]), delivery(2, [dosa])]))?.dishId).toBe("D1815");
    const tied = buildTaste([delivery(0, [kadai]), delivery(1, [dosa]), delivery(2, [kadai]), delivery(3, [dosa])]);
    expect(usualDish(tied)).toBeNull();
    expect(topRepeats(tied).map((entry) => entry.dishId)).toEqual(["D1815", "D2114"]);
    expect(usualDish(buildTaste([delivery(0, [kadai])]))).toBeNull();
  });
});

describe("section 6 reference scores (R05, R11, R19)", () => {
  const lunch = "lunch" as const;
  const histories = {
    none: null,
    one: buildTaste([delivery(0.2, [kadai])]),
    five: buildTaste([0, 3, 9, 20, 45].map((age) => delivery(age, [kadai]))),
  };
  for (const [name, taste] of Object.entries(histories) as [keyof typeof histories, (typeof histories)[keyof typeof histories]][]) {
    it(`reproduces the ${name} history column within 0.000001`, () => {
      const scored = scoreGroup(group, { taste, meal: lunch });
      scored.forEach((entry, index) => expect(Math.abs(entry.score - reference[name][index])).toBeLessThan(0.000001));
    });
  }
  it("uses the design's affinities and active denominators", () => {
    const one = scoreGroup(group, { taste: histories.one, meal: lunch });
    expect(one.map((entry) => entry.values.affinity)).toEqual([0, expect.closeTo(1, 12), expect.closeTo(1, 12), expect.closeTo(1 / 3, 12)]);
    expect(Object.values(one[0].weights).reduce((sum, weight) => sum + weight!, 0)).toBeCloseTo(60, 12);
    const five = scoreGroup(group, { taste: histories.five, meal: lunch });
    expect(Object.values(five[0].weights).reduce((sum, weight) => sum + weight!, 0)).toBeCloseTo(100, 12);
    const cold = scoreGroup(group, { taste: null, meal: lunch });
    expect(Object.values(cold[0].weights).reduce((sum, weight) => sum + weight!, 0)).toBe(50);
  });
  it("selects the two dominant reasons", () => {
    expect(scoreGroup(group, { taste: null, meal: lunch })[0].reason).toEqual({ code: "rating" });
    expect(scoreGroup(group, { taste: histories.five, meal: lunch })[1].reason).toEqual({ code: "affinity", evidence: { kind: "base", label: "kadai paneer" } });
  });
  it("orders D2114 first cold and D1815 first after one and five deliveries", () => {
    const top = (taste: Taste | null) => personalOrder(ranked(group), { taste, meal: lunch, named: null, demoteDesserts: true }).ordered[0].offer.best.dish_id;
    expect(top(null)).toBe("D2114");
    expect(top(histories.one)).toBe("D1815");
    expect(top(histories.five)).toBe("D1815");
  });
  it("rewards the dish matching a reversed history (R05)", () => {
    const dosa = buildTaste([0, 3, 9, 20, 45].map((age) => delivery(age, [{ dishId: "D2114", name: "Mysore Masala Dosa (Regular)", spice: 4 }], "R085", "South Indian")));
    const kadaiFirst = scoreGroup(group, { taste: histories.five, meal: lunch });
    const dosaFirst = scoreGroup(group, { taste: dosa, meal: lunch });
    expect(dosaFirst[0].score - dosaFirst[1].score).toBeGreaterThan(kadaiFirst[0].score - kadaiFirst[1].score);
    expect(dosaFirst[0].score).toBeGreaterThan(dosaFirst[1].score);
  });
});

describe("rating, price and ETA scaling (R07, R19)", () => {
  it("maps rating means 3, 4 and 5 to 0, 0.5 and 1 and clamps below 3", () => {
    expect(ratingValue(3, 3)).toBe(0);
    expect(ratingValue(4, 4)).toBe(0.5);
    expect(ratingValue(5, 5)).toBe(1);
    expect(ratingValue(2, 2.5)).toBe(0);
  });
  it("applies the range floors only to the denominator", () => {
    expect(inverseScale([272, 286], 100).map((value) => value * 10)).toEqual([expect.closeTo(1.4, 12), 0]);
    expect(inverseScale([19, 27], 15).map((value) => value * 10)).toEqual([expect.closeTo(80 / 15, 12), 0]);
    expect(inverseScale([300, 300, 300], 100)).toEqual([0.5, 0.5, 0.5]);
    expect(inverseScale([200, 300], 100)).toEqual([1, 0]);
    expect(inverseScale([200, 450], 100)).toEqual([1, 0]);
    expect(inverseScale([10, 25], 15)).toEqual([1, 0]);
    expect(inverseScale([10, 40], 15)).toEqual([1, 0]);
    // Paise: the same ₹14 spread with a 10,000 paise floor gives the same strength.
    expect(inverseScale([27_200, 28_600], 10_000)).toEqual(inverseScale([272, 286], 100));
  });
  it("never cites a tied signal and falls back to neutral facts", () => {
    const twin = offer({ id: "D9001", name: "Kadai Paneer (Regular)", restaurant: "Tadka Cafe 73", rid: "R073", cuisine: "North Indian", price: 272, eta: 27, dish: 4.5, rest: 4.6 });
    expect(scoreGroup([D1815, { ...twin }], { taste: null, meal: "lunch" }).map((entry) => entry.reason)).toEqual([null, null]);
    expect(scoreGroup([D2114], { taste: null, meal: "lunch" })[0].reason).toBeNull();
    // Cheaper never loses affordability, whatever was spent before.
    const cheap = scoreGroup([D2114, D2421], { taste: buildTaste([delivery(0, [{ dishId: "D2421", name: "Chole Bhature (Special)", spice: 4 }], "R097")]), meal: null });
    expect(cheap[0].values.affordability).toBeGreaterThan(cheap[1].values.affordability!);
  });
  it("describes only high meal fit as a meal pick", () => {
    const masala = offer({ id: "D0101", name: "Masala Dosa (Regular)", restaurant: "A", rid: "R001", cuisine: "South Indian", price: 200, eta: 20, dish: 4, rest: 4 });
    const bhel = offer({ id: "D0102", name: "Bhel Puri (Regular)", restaurant: "B", rid: "R002", cuisine: "Street Food", price: 200, eta: 20, dish: 4, rest: 4 });
    expect(scoreGroup([masala, bhel], { taste: null, meal: "breakfast" })[0].reason).toEqual({ code: "meal", evidence: { meal: "breakfast" } });
    // Snack: bhel H, masala M. Masala's meal delta is negative, so no meal claim.
    expect(scoreGroup([masala, bhel], { taste: null, meal: "snack" })[0].reason).toBeNull();
  });
});

describe("relevance groups (R09, R12, R17)", () => {
  const savoury = ["Masala Dosa (Regular)", "Veg Thali (Regular)", "Paneer Butter Masala (Regular)", "Veg Dum Biryani (Regular)"]
    .map((name, index) => offer({ id: `D10${index}0`, name, restaurant: "S" + index, rid: `R10${index}`, cuisine: "North Indian", price: 250, eta: 25, dish: 3.6, rest: 3.6 }));
  const sweet = offer({ id: "D2000", name: "Gulab Jamun (Regular)", restaurant: "Sweets", rid: "R200", cuisine: "Desserts", price: 150, eta: 15, dish: 5, rest: 5, spice: 0 });
  const ids = (list: RankedOffer[]) => list.map((entry) => entry.offer.best.dish_id);
  it.each(["breakfast", "lunch", "dinner", null] as const)("keeps a top-rated dessert below comparable savoury dishes (%s)", (meal) => {
    const { ordered } = personalOrder(ranked([sweet, ...savoury]), { taste: null, meal, named: null, demoteDesserts: true });
    expect(ids(ordered).slice(0, 3)).not.toContain("D2000");
    expect(ids(ordered).at(-1)).toBe("D2000");
  });
  it("does not demote desserts when the effective meal is snack or dessert is requested", () => {
    const { ordered } = personalOrder(ranked([sweet, ...savoury]), { taste: null, meal: "snack", named: null, demoteDesserts: false });
    expect(ids(ordered)[0]).toBe("D2000");
  });
  it("keeps desserts available when they are the only matches", () => {
    const { ordered } = personalOrder(ranked([sweet]), { taste: null, meal: "dinner", named: null, demoteDesserts: true });
    expect(ids(ordered)).toEqual(["D2000"]);
  });
  it("orders a named meal H, M, L without implicit meal points", () => {
    const thali = savoury[1]; // dinner H
    const dosa = savoury[0]; // dinner M
    const upma = offer({ id: "D3000", name: "Rava Upma (Regular)", restaurant: "U", rid: "R300", cuisine: "South Indian", price: 100, eta: 10, dish: 5, rest: 5 }); // dinner L
    const { ordered } = personalOrder(ranked([upma, dosa, thali]), { taste: null, meal: "breakfast", named: "dinner", demoteDesserts: true });
    expect(ids(ordered)).toEqual([thali.best.dish_id, dosa.best.dish_id, upma.best.dish_id]);
    expect(scoreGroup([upma], { taste: null, meal: null })[0].weights.meal).toBeUndefined();
  });
  it("puts explicit preference groups ahead of historical taste", () => {
    const mild = offer({ id: "D4000", name: "Idli Sambar (Regular)", restaurant: "M", rid: "R400", cuisine: "South Indian", price: 250, eta: 30, dish: 3, rest: 3, spice: 1 });
    const spicyHistory = buildTaste([0, 1, 2, 3, 4].map((age) => delivery(age, [kadai])));
    const entries: RankedOffer[] = [{ offer: D1815, exact: false, tier: 1, gap: 2 }, { offer: mild, exact: false, tier: 1, gap: 0 }];
    expect(ids(personalOrder(entries, { taste: spicyHistory, meal: null, named: null, demoteDesserts: true }).ordered)[0]).toBe("D4000");
  });
  it("switches Masala Dosa and Bhel Puri between 10:30 and 17:00 without a named meal", () => {
    const masala = offer({ id: "D0101", name: "Masala Dosa (Regular)", restaurant: "A", rid: "R001", cuisine: "South Indian", price: 200, eta: 20, dish: 4, rest: 4 });
    const bhel = offer({ id: "D0102", name: "Bhel Puri (Regular)", restaurant: "B", rid: "R002", cuisine: "Street Food", price: 200, eta: 20, dish: 4, rest: 4 });
    const at = (time: string) => ids(personalOrder(ranked([bhel, masala]), { taste: null, meal: mealAt(new Date(`2026-12-23T${time}:00+05:30`)), named: null, demoteDesserts: true }).ordered);
    expect(at("10:30")).toEqual(["D0101", "D0102"]);
    expect(at("17:00")).toEqual(["D0102", "D0101"]);
  });
  it("defers repeated bases across restaurants within a group", () => {
    // By score after five deliveries: D1815, D0618, D2421, D2114. D0618 repeats the Kadai Paneer base, so it moves last.
    const five = buildTaste([0, 1, 2, 3, 4].map((age) => delivery(age, [kadai])));
    const scores = scoreGroup(group, { taste: five, meal: "lunch" });
    expect(scores[2].score).toBeGreaterThan(scores[3].score);
    const { ordered } = personalOrder(ranked(group), { taste: five, meal: "lunch", named: null, demoteDesserts: true });
    expect(ids(ordered)).toEqual(["D1815", "D2421", "D2114", "D0618"]);
  });
});
