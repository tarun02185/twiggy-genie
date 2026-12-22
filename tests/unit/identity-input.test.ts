import { expect, it } from "vitest";
import { evaluationProfileInput, profileInput } from "../../src/contracts/identity";
import { safeAccountReturn } from "../../src/lib/account-navigation";

const candidate = { diet: "veg", city: "Bengaluru", allergens: [" Peanuts ", "eggs", "peanut"] };

it("normalizes and deduplicates restrictions without inventing a budget", () => {
  expect(evaluationProfileInput.parse(candidate)).toEqual({
    diet: "veg",
    city: "Bengaluru",
    allergens: ["egg", "peanut"],
  });
  expect(evaluationProfileInput.parse({ ...candidate, budget: 0 }).budget).toBe(0);
});

it.each(["nuts", "unknown", "none"])("rejects unknown or ambiguous allergen %s", (allergen) => {
  expect(evaluationProfileInput.safeParse({ ...candidate, allergens: [allergen] }).success).toBe(false);
});

it("requires the exact evaluation fields and a supported city", () => {
  expect(evaluationProfileInput.safeParse({ ...candidate, role: "admin" }).success).toBe(false);
  expect(evaluationProfileInput.safeParse({ ...candidate, city: "Unknown" }).success).toBe(false);
  expect(evaluationProfileInput.safeParse({ ...candidate, budget: null }).success).toBe(false);
});

it("trims the street address and requires a coordinate pair", () => {
  expect(profileInput.parse({ ...candidate, address: " Sample road ", budget: null }).address).toBe("Sample road");
  expect(profileInput.safeParse({ ...candidate, address: "Sample road", lat: 0 }).success).toBe(false);
  expect(profileInput.safeParse({ ...candidate, address: "Sample road", budget: 0.5 }).success).toBe(false);
});

it("only preserves supported local account return paths", () => {
  expect(safeAccountReturn("/profile")).toBe("/profile");
  expect(safeAccountReturn("/genie")).toBe("/genie");
  const thread = "/genie/52113dcd-d2af-4603-a755-55a011099d68";
  expect(safeAccountReturn(thread)).toBe(thread);
  expect(safeAccountReturn(`${thread}?next=/profile`)).toBeNull();
  expect(safeAccountReturn("//elsewhere.example/profile")).toBeNull();
  expect(safeAccountReturn("https://elsewhere.example/profile")).toBeNull();
});
