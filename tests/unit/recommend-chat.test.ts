import { describe, expect, it } from "vitest";
import { dishExclusions, mealOnly, namedMeal } from "../../src/ai/conversation";
import { neutralText, readReasons, reasonText } from "../../src/ai/reasons";
import type { Offer } from "../../src/contracts/discovery";
import { reasonsKey } from "../../src/contracts/reasons";

function offer(id: string, name: string, cuisine = "North Indian"): Offer {
  return {
    restaurant: { restaurant_id: "R073", name: "Tadka Cafe 73", city: "Bengaluru", cuisine, rating: 4.6, is_open: true, price_band: 2 },
    best: { dish_id: id, name, veg_type: "veg", jain_friendly: false, spice_level: 4, allergens: [], price: 272, prep_minutes: 10, rating: 4.5, eta: 27 },
  };
}
const kadai = offer("D1815", "Kadai Paneer (Regular)");
const dosa = offer("D2114", "Mysore Masala Dosa (Regular)", "South Indian");
const meta = (entries: unknown) => ({ [reasonsKey]: entries });

describe("named meals in chat (R09)", () => {
  it.each([
    ["Show me lunch ideas", "lunch"], ["what should I have for breakfast", "breakfast"], ["evening snack please", "snack"],
    ["tea-time snacks", "snack"], ["something for dinner", "dinner"], ["supper tonight", "dinner"], ["paneer", undefined],
    ["launch the app", undefined],
  ])("%s → %s", (text, meal) => expect(namedMeal(text)).toBe(meal));

  it("treats only meal-and-filler messages as meal-only requests", () => {
    for (const text of ["Show me lunch ideas", "dinner", "Suggest some breakfast options please", "what's good for dinner tonight?", "tea-time snacks"]) {
      expect(mealOnly(text)).toBe(true);
    }
    for (const text of ["paneer for dinner", "something light for lunch", "lunch under 300", "spicy dinner", "show me ideas"]) {
      expect(mealOnly(text)).toBe(false);
    }
  });
});

describe("dish exclusions", () => {
  it("removes a named family or base from the request", () => {
    expect(dishExclusions("no dosa today, something different")).toEqual({ exclude: ["dosa"], rest: "today, something different" });
    expect(dishExclusions("anything but biryani")).toEqual({ exclude: ["biryani"], rest: "" });
    expect(dishExclusions("lunch without kadai paneer")).toEqual({ exclude: ["kadai paneer"], rest: "lunch" });
    expect(dishExclusions("skip dosas tonight").exclude).toEqual(["dosa"]);
  });

  it("leaves allergies, spice and unknown words to the existing parsers", () => {
    for (const text of ["no peanuts", "not spicy", "no onion please", "without nuts", "dosa"]) {
      expect(dishExclusions(text)).toEqual({ exclude: [], rest: text });
    }
  });
});

describe("private reasons adapter (R21)", () => {
  it("keeps supported reasons for returned offers only", () => {
    const reasons = readReasons(meta({
      D1815: { code: "affinity", evidence: { kind: "base", label: "kadai paneer" } },
      D2114: { code: "rating" },
      D9999: { code: "rating" },
    }), [kadai, dosa]);
    expect([...reasons.keys()]).toEqual(["D1815", "D2114"]);
    expect(reasonText(reasons.get("D1815"), kadai)).toBe("Like the Kadai Paneer you've ordered before");
    expect(reasonText(reasons.get("D2114"), dosa)).toBe("Dish 4.5/5 · restaurant 4.6/5");
  });

  it("drops malformed, extra-field, unknown-code and off-taxonomy evidence", () => {
    const reasons = readReasons(meta({
      D1815: { code: "affinity", evidence: { kind: "base", label: "pizza" } },
      D2114: { code: "affinity", evidence: { kind: "cuisine", label: "North Indian" } },
    }), [kadai, dosa]);
    expect(reasons.size).toBe(0);
    for (const entry of [{ code: "rating", note: "x" }, { code: "secret" }, { code: "meal", evidence: { meal: "brunch" } }, "rating", null, 3,
      { code: "affinity", evidence: { kind: "family", label: "not-a-family" } }]) {
      expect(readReasons(meta({ D1815: entry }), [kadai]).size).toBe(0);
    }
    for (const value of [undefined, null, "x", [], { other: {} }, meta([]), meta("D1815")]) {
      expect(readReasons(value, [kadai]).size).toBe(0);
    }
  });

  it("drops real taxonomy labels and meal fits that belong to another dish", () => {
    for (const evidence of [{ kind: "base", label: "kadai paneer" }, { kind: "family", label: "paneer" }]) {
      expect(readReasons(meta({ D2114: { code: "affinity", evidence } }), [dosa]).size).toBe(0);
    }
    expect(readReasons(meta({ D1815: { code: "meal", evidence: { meal: "breakfast" } } }), [kadai]).size).toBe(0);
  });

  it("renders fixed text for every code and neutral facts otherwise", () => {
    const texts = {
      family: reasonText({ code: "affinity", evidence: { kind: "family", label: "paneer" } }, kadai),
      cuisine: reasonText({ code: "affinity", evidence: { kind: "cuisine", label: "North Indian" } }, kadai),
      spice: reasonText({ code: "spice" }, kadai),
      meal: reasonText({ code: "meal", evidence: { meal: "dinner" } }, kadai),
      speed: reasonText({ code: "speed" }, kadai),
      affordability: reasonText({ code: "affordability" }, kadai),
      familiarity: reasonText({ code: "familiarity" }, kadai),
    };
    expect(texts).toEqual({
      family: "Similar to the paneer dishes you've ordered",
      cuisine: "North Indian, like your past orders",
      spice: "Spice 4/5, close to what you usually order",
      meal: "A good pick for dinner",
      speed: "About 27 min, faster than the other matches on average",
      affordability: "₹272, cheaper than the other matches on average",
      familiarity: "From Tadka Cafe 73, where you've ordered before",
    });
    expect(reasonText(undefined, kadai)).toBe(neutralText(kadai));
    expect(neutralText(kadai)).toBe("₹272 · about 27 min");
  });
});
