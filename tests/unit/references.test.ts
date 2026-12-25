import { describe, expect, it } from "vitest";
import { budgetIntent, foodTerms, foodWordsFromText, refinement, restrictionSummary } from "../../src/ai/language";
import { isPronoun, mentionedPositions, resolveIn } from "../../src/ai/references";
import { editIntent } from "../../src/ai/turn-intent";

const list = [
  { id: "D1547", name: "Millet Khichdi (Combo)", price: 270, spice: 1 },
  { id: "D1537", name: "Sprouts Chaat (Regular)", price: 270, spice: 3 },
  { id: "D1540", name: "Sprouts Chaat (Large)", price: 250, spice: 2 },
  { id: "D2429", name: "Idli Sambar", price: 184, spice: 0 },
  { id: "D0341", name: "Sprouts Chaat (Combo)", price: 218, spice: 3 },
];

describe("reference resolution against the displayed list", () => {
  it.each([
    ["add the 1st one", ["D1547"]], ["the first one", ["D1547"]], ["second option", ["D1537"]], ["option 3", ["D1540"]],
    ["#4", ["D2429"]], ["number five", ["D0341"]], ["the 5th", ["D0341"]], ["the last one", ["D0341"]],
    ["the secnd one", ["D1537"]], ["the cheapest one", ["D2429"]], ["compare the second and fourth", ["D1537", "D2429"]],
    ["Millet Khichdi", ["D1547"]], ["milet kichdi", ["D1547"]], ["d2429", ["D2429"]],
  ])("%s", (phrase, ids) => {
    expect(resolveIn(phrase, list)).toEqual({ kind: "found", ids });
  });

  it("asks when several variants share the words and never guesses beyond the list", () => {
    expect(resolveIn("sprouts chaat", list).kind).toBe("ambiguous");
    expect(resolveIn("the seventh one", list)).toEqual({ kind: "out_of_range", position: 7, size: 5 });
    expect(resolveIn("paneer tikka", list).kind).toBe("none");
    expect(resolveIn("the first one", [])).toEqual({ kind: "none" });
  });

  it("supports both, the other one and superlatives over two items", () => {
    const pair = list.slice(0, 2);
    expect(resolveIn("add both", pair)).toEqual({ kind: "found", ids: ["D1547", "D1537"] });
    expect(resolveIn("the other one", pair, { focus: "D1547" })).toEqual({ kind: "found", ids: ["D1537"] });
    expect(resolveIn("the spicier one", pair)).toEqual({ kind: "found", ids: ["D1537"] });
    expect(resolveIn("both", list).kind).toBe("ambiguous");
  });

  it("does not read quantities or prices as positions", () => {
    expect(mentionedPositions("make it two")).toEqual([]);
    expect(mentionedPositions("under fifty rupees")).toEqual([]);
    expect(isPronoun("it")).toBe(true);
    expect(isPronoun("the khichdi")).toBe(false);
  });
});

describe("follow-up intents", () => {
  it.each([
    ["add the 1st one", "add", 1], ["make that two", "set", 2], ["add two more", "increment", 2], ["remove one", "decrement", 1],
    ["one less", "decrement", 1], ["Replace this", "replace", 1], ["swap it", "replace", 1], ["the second one", "add", 1],
    ["I want the 3rd one", "add", 1], ["Actually, make it three", "set", 3], ["Replace it with the second option", "swap", 1],
  ])("%s", (text, action, quantity) => {
    expect(editIntent(text)).toMatchObject({ action, quantity });
  });

  it.each([
    ["Increase my budget to 600", { kind: "set", key: "max_total", amount: 600 }],
    ["I can spend 500 instead", { kind: "set", key: "max_total", amount: 500 }],
    ["Remove the budget for this order", { kind: "remove", keys: ["max_total", "max_price"] }],
    ["Forget the earlier price limit", { kind: "remove", keys: ["max_total", "max_price"] }],
    ["Keep it below 250 per item", { kind: "set", key: "max_price", amount: 249 }],
    ["raise the budget to ₹1,200", { kind: "set", key: "max_total", amount: 1200 }],
  ])("budget revision: %s", (text, expected) => {
    expect(budgetIntent(text)).toEqual(expected);
  });

  it("leaves searches, delivery limits and restrictions to other parsers", () => {
    expect(budgetIntent("Show me something spicy under ₹300")).toBeNull();
    expect(budgetIntent("remove the delivery time limit")).toBeNull();
    expect(budgetIntent("no peanuts")).toBeNull();
    expect(budgetIntent("Keep it within 30 minutes")).toBeNull();
    expect(budgetIntent("Don't raise the budget to 600")).toBeNull();
    expect(budgetIntent("Do not remove the budget")).toBeNull();
    expect(resolveIn("the first or second", list).kind).toBe("ambiguous");
  });

  it("recognizes relative refinements", () => {
    expect(refinement("Actually, find something less spicy")).toEqual({ kind: "less_spicy" });
    expect(refinement("show me cheaper ones")).toEqual({ kind: "cheaper" });
    expect(refinement("options like the third one")).toEqual({ kind: "similar" });
    expect(refinement("add the first one")).toBeNull();
  });

  it("summarizes active restrictions without inventing a budget", () => {
    expect(restrictionSummary({ diet: "jain", allergens: ["gluten"] }, { diet: "veg", avoid: ["peanut"], max_total: 299 }))
      .toBe("Jain, no gluten or peanuts, up to ₹299");
    expect(restrictionSummary({ diet: "nonveg", allergens: [] }, {})).toBe("");
  });
});

it("keeps only food words from a proposed query", () => {
  expect(foodTerms("paneer comforting dish")).toBe("paneer");
  expect(foodTerms("spicy paneer tikka")).toBe("paneer tikka");
  expect(foodTerms("Garden Kitchen 12")).toBe("garden kitchen 12");
  expect(foodTerms("something tasty")).toBeUndefined();
});

it("guesses food words from chatty text for a confirming search", () => {
  expect(foodWordsFromText("I'm craving something comforting with paneer")).toBe("paneer");
  expect(foodWordsFromText("I'm hungry, what do you have?")).toBeUndefined();
});
