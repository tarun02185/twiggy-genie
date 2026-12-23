import { expect, it } from "vitest";
import { validateProposal } from "../../src/ai/discovery-workflow";
import { editIntent, resolveReference } from "../../src/ai/turn-intent";

it("accepts explicit nulls from a live provider while enforcing the domain schema", () => {
  const wire = { action: "search", query: "curry", quantity: null, target_id: null,
    hard: { max_total: null, diet: "veg" }, soft: { spice: null }, unresolved: [] };
  expect(validateProposal(wire)).toEqual({ action: "search", query: "curry", hard: { diet: "veg" }, soft: {}, unresolved: [] });
  for (const change of [{ quantity: 0 }, { quantity: 1.2 }, { action: "place_order" }, { hard: { approve: true } }]) {
    expect(() => validateProposal({ ...wire, ...change })).toThrow();
  }
});

it.each([
  ["Please make it two", "set", 2], ["Change the dosa to 3", "set", 3], ["Two more", "increment", 2],
  ["Add one more of the dosa", "increment", 1], ["Add another", "increment", 1], ["Double it", "double", 1],
  ["I'll take the first one", "add", 1], ["Put in three of those", "add", 3], ["Drop the dosa from my basket", "remove", 1],
  ["Replace the dosa with something milder", "swap", 1],
])("interprets %s", (text, action, quantity) => {
  expect(editIntent(String(text))).toMatchObject({ action, quantity });
});

it("asks about duplicate named references and resolves the user's ordinal selection", () => {
  const items = [{ dish_id: "D0001", name: "Plain Dosa" }, { dish_id: "D0002", name: "Plain Dosa" }];
  expect(resolveReference("the plain dosa", items, null)).toBeUndefined();
  expect(resolveReference("the second option", items, null)).toBe("D0002");
});
