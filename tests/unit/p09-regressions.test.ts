import { describe, expect, it } from "vitest";
import type { Offer } from "../../src/contracts/discovery";
import { discoveryConstraints, reconcileLimits } from "../../src/ai/discovery-input";
import { categoryQuery, foodTerms } from "../../src/ai/language";
import { requestedFood, servingsHint, unmatchedDishQuery } from "../../src/ai/turn-intent";
import { queryTier } from "../../src/commerce/ranking";

// Regressions from the P09 official benchmark (p09-live-baseline-1). Each names the general
// behaviour that failed; none depends on a case ID, expected answer or specific catalogue row.

describe("P09-R1 · strict 'under N' and a model reading the same words as N agree", () => {
  it("treats a one-rupee difference from strict-under rounding as the same limit", () => {
    const parsed = discoveryConstraints("a vegetarian dinner without dairy under 350");
    expect(parsed.hard.max_total).toBe(349);
    expect(reconcileLimits(parsed.hard, { max_total: 350 }, parsed.priceWords)).toEqual({ proposal: {} });
    expect(reconcileLimits(parsed.hard, { max_price: 350 }, parsed.priceWords)).toEqual({ proposal: {} });
  });
  it("keeps inclusive and per-unit readings distinct from strict basket limits", () => {
    const inclusive = discoveryConstraints("Find lunch within 400");
    expect(reconcileLimits(inclusive.hard, { max_total: 401 }, inclusive.priceWords)).toEqual({ conflict: "max_total" });
    expect(reconcileLimits({ max_total: 400 }, { max_total: 399 })).toEqual({ conflict: "max_total" });
    expect(reconcileLimits({ max_price: 250 }, { max_total: 600 })).toEqual({ conflict: "max_total" });
    expect(reconcileLimits({ max_total: 500, max_price: 250 }, { max_price: 500 })).toEqual({ conflict: "max_price" });
    expect(discoveryConstraints("Lunch below 240 each, up to 450 total").hard).toEqual({ max_price: 239, max_total: 450 });
  });
  it("still asks when the two readings genuinely disagree, and keeps unrelated proposed limits", () => {
    expect(reconcileLimits({ max_total: 349 }, { max_total: 500 })).toEqual({ conflict: "max_total" });
    expect(reconcileLimits({ max_total: 349 }, { max_eta: 30 })).toEqual({ proposal: { max_eta: 30 } });
    expect(reconcileLimits({ max_eta: 30 }, { max_eta: 45 })).toEqual({ conflict: "max_eta" });
  });
});

describe("P09-R2 · diet and restriction words are never searched as dish names", () => {
  it.each(["jain", "vegetarian", "light jain lunch", "gluten free jain food", "vegan", "dairy free"])("%s has no food terms", (query) => {
    expect(foodTerms(query)).toBeUndefined();
  });
  it("keeps real dish words, including names that contain 'veg'", () => {
    expect(foodTerms("jain paneer")).toBe("paneer");
    expect(foodTerms("veg biryani")).toBe("veg biryani");
    expect(foodTerms("dessert")).toBe("dessert");
  });
});

describe("P09-R3 · a category word matches its plural cuisine", () => {
  const offer = (name: string, cuisine: string): Offer => ({
    restaurant: { restaurant_id: "R999", name: "Sweet Co 1", city: "Delhi", cuisine, rating: 4, is_open: true, price_band: 2 },
    best: { dish_id: "D9999", name, veg_type: "veg", jain_friendly: false, spice_level: 0, allergens: [], price: 120, prep_minutes: 10, rating: 4, eta: 20 },
  });
  it("'dessert' finds dishes at Desserts restaurants and nothing elsewhere", () => {
    expect(queryTier(offer("Gulab Jamun", "Desserts"), "dessert", false)).toBe(2);
    expect(queryTier(offer("Pav Bhaji", "Street Food"), "dessert", false)).toBeNull();
  });
});

describe("P09-R4 · a stated number of servings is remembered for the choice", () => {
  it.each([["chicken biryani for two", 2], ["masala dosa for 3 people", 3], ["biryani for four of us", 4]])("%s → %i", (text, n) => {
    expect(servingsHint(String(text))).toBe(n);
  });
  it("distinguishes servings from money, decimals and durations", () => {
    expect(servingsHint("show me meals for eleven people")).toBe(11);
    for (const text of ["for 2 hours", "for 2.50 rupees", "for 2,000", "for 20 minutes"]) expect(servingsHint(text)).toBeUndefined();
    expect(requestedFood("show me idli for eleven people")).toMatchObject({ dish: "idli", quantity: 11 });
  });
  it.each(["something nice", "dinner for one", "make it two", "under 200 for the office", "ready in two minutes"])("%s has no servings hint", (text) => {
    expect(servingsHint(text)).toBeUndefined();
  });
});

describe("P09-R5 · results that only match a restaurant name are not presented as the named dish", () => {
  it("flags a named dish with no dish-name match among the shown offers", () => {
    expect(unmatchedDishQuery("chicken biryani", ["Chicken Kathi Roll", "Chicken Kathi Roll (Combo)"])).toBe(true);
    expect(unmatchedDishQuery("biryani", ["Pani Puri", "Bhel Puri"])).toBe(true);
  });
  it("accepts real matches and cuisine or category searches", () => {
    expect(unmatchedDishQuery("chicken biryani", ["Hyderabadi Chicken Biryani"])).toBe(false);
    expect(unmatchedDishQuery("chinese", ["Veg Manchurian"])).toBe(false);
    expect(unmatchedDishQuery("dessert", ["Gulab Jamun"])).toBe(false);
    expect(unmatchedDishQuery(undefined, ["Gulab Jamun"])).toBe(false);
  });
});

describe("P09-R6 · the customer's own category word is searched when no dish was proposed", () => {
  it.each([["a dessert under 150", "dessert"], ["any sweets?", "dessert"], ["mithai chahiye", "dessert"]])("%s → %s", (text, query) => {
    expect(categoryQuery(String(text))).toBe(query);
  });
  it.each(["a vegetarian dinner without dairy under 350", "sweet and spicy noodles", "jain food, gluten free"])("%s has no category word", (text) => {
    expect(categoryQuery(text)).toBeUndefined();
  });
});
