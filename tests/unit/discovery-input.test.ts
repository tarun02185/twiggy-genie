import { expect, it } from "vitest";
import { applyHardFilters, discoveryConstraints, safeUserText } from "../../src/ai/discovery-input";

it("collects every listed exclusion before the next clause and retains a separate deadline", () => {
  expect(discoveryConstraints("Dairy-free dosa, no eggs, soy, or peanuts, within 25 minutes").hard)
    .toMatchObject({ max_eta: 25, avoid: ["egg", "soy", "peanut", "dairy"] });
});

it("preserves strict budget, inclusive delivery time and allergens with punctuation", () => {
  const result = discoveryConstraints("Spicy vegetarian dosas under ₹300, arrives in 30 minutes, no peanuts.");
  expect(result).toEqual({ priceWords: { max_total: 300 }, hard: { max_total: 299, max_eta: 30, min_spice: 4, diet: "veg", avoid: ["peanut"] } });
  expect(applyHardFilters({ max_total: 500, max_eta: 45, diet: "nonveg", avoid: ["egg"] }, result.hard))
    .toMatchObject({ max_total: 299, max_eta: 30, diet: "veg", avoid: ["egg", "peanut"] });
});

it("redacts saved addresses, contact details and bearer values before storing or prompting", () => {
  const safe = safeUserText("Dosa at 14 Test (West) Road, email diner@example.com. Bearer sample-token", "14 Test (West) Road");
  expect(safe).toBe("Dosa at [address], email [email]. [credential]");
  expect(safeUserText("key AIza" + "Sy0123456789abcdefghijKLMNOPQRSTU please", null)).toBe("key [credential] please");
  expect(discoveryConstraints("Show idli without nuts.").clarify).toBeTruthy();
  expect(discoveryConstraints("Show idli under ₹ 20.5.").clarify).toBeTruthy();
});
