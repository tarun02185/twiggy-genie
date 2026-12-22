import type { Filters } from "../contracts/discovery";
import type { Allergen, Diet } from "../contracts/identity";

export function safeUserText(text: string, address: string | null): string {
  let value = text;
  if (address) {
    const escaped = address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    value = value.replace(new RegExp(escaped, "gi"), "[address]");
  }
  return value
    .replace(/\b(?:gsk_|tg_(?:eval|genie|personal)_)[A-Za-z0-9_-]+/gi, "[credential]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "[credential]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email]")
    .replace(/\b(?:deliver(?:y)? to|my address is|send it to)\s+[^\n.!?]+/gi, "[address]")
    .replace(/https?:\/\/[^\s]+/gi, "[link]");
}

const dietOrder: Diet[] = ["jain", "veg", "eggetarian", "nonveg"];
const restrictions: [RegExp, Allergen][] = [
  [/^peanuts?\b/i, "peanut"], [/^tree[\s_-]*nuts?\b/i, "tree_nut"], [/^(?:dairy|milk)\b/i, "dairy"],
  [/^eggs?\b/i, "egg"], [/^gluten\b/i, "gluten"], [/^soy\b/i, "soy"], [/^shellfish\b/i, "shellfish"],
];

export function discoveryConstraints(text: string): { hard: Filters; clarify?: string } {
  const hard: Filters = {};
  const avoid = new Set<Allergen>();
  const exclusions = /\b(?:no|without|avoid(?:ing)?|allergic to)\s+([^,.!?;]+)/gi;
  for (const constraint of text.matchAll(exclusions)) {
    const terms = constraint[1].split(/\s+(?:and|or)\s+/i);
    for (const term of terms) {
      const match = restrictions.find(([pattern]) => pattern.test(term));
      if (match) avoid.add(match[1]);
      else if (/^nuts?\b/i.test(term)) return { hard, clarify: "Do you avoid peanuts, tree nuts, or both?" };
      else return { hard, clarify: "Which ingredient should I avoid?" };
    }
  }
  if (avoid.size) hard.avoid = [...avoid];

  const hasNonveg = /\bnon[ -]?(?:veg|vegetarian)\b/i.test(text);
  if (/\bjain\b/i.test(text)) hard.diet = "jain";
  else if (!hasNonveg && /\b(?:vegetarian|veg)\b/i.test(text)) hard.diet = "veg";
  else if (/\beggetarian\b/i.test(text)) hard.diet = "eggetarian";
  else if (hasNonveg) hard.diet = "nonveg";

  const budgetPattern = /\b(under|below|less than|up to|within|at most|budget(?: of)?)[\s:]+(₹\s*|INR\s*|Rs\.?\s*)?(\d+(?:,\d{3})*)(?!\d|[.,]\d)(?=\s|[.!?,]|$)/gi;
  for (const match of text.matchAll(budgetPattern)) {
    const after = text.slice((match.index ?? 0) + match[0].length);
    const time = /^\s*(?:min(?:ute)?s?\b)/i.test(after);
    const amount = Number(match[3].replace(/,/g, ""));
    const limit = amount - (/^(?:under|below|less than)$/i.test(match[1]) ? 1 : 0);
    if (limit < 0) return { hard, clarify: "What budget or delivery time would work for you?" };
    if (time) {
      if (limit < 1 || limit > 240) return { hard, clarify: "What delivery time in minutes works for you?" };
      hard.max_eta = Math.min(hard.max_eta ?? limit, limit);
    } else {
      if (!Number.isSafeInteger(amount) || limit > 10_000_000) return { hard, clarify: "What is your budget in whole rupees?" };
      hard.max_total = Math.min(hard.max_total ?? limit, limit);
    }
  }
  const arrival = /\b(?:arriv(?:e|es|ing)\s+in|delivery\s+in)\s+(\d+)\s*min(?:ute)?s?\b/gi;
  for (const match of text.matchAll(arrival)) {
    const minutes = Number(match[1]);
    if (minutes < 1 || minutes > 240) return { hard, clarify: "What delivery time in minutes works for you?" };
    hard.max_eta = Math.min(hard.max_eta ?? minutes, minutes);
  }
  if (/(?:₹\s*|\bINR\s*|\bRs\.?\s*)\d+\.\d/i.test(text)) return { hard, clarify: "What is your budget in whole rupees?" };
  if (/\bspicy\b/i.test(text) && !/\b(?:less|not|non)[ -]spicy\b/i.test(text)) hard.min_spice = 4;
  if (/\b(?:not|non)[ -]spicy\b/i.test(text)) hard.max_spice = 1;
  return { hard };
}

export function applyHardFilters(proposed: Filters, hard: Filters): Filters {
  const diets = [proposed.diet, hard.diet].filter((diet): diet is Diet => diet !== undefined);
  return {
    ...proposed,
    diet: diets.length ? dietOrder[Math.min(...diets.map((diet) => dietOrder.indexOf(diet)))] : undefined,
    avoid: [...new Set([...(proposed.avoid ?? []), ...(hard.avoid ?? [])])],
    max_total: hard.max_total === undefined ? proposed.max_total : Math.min(hard.max_total, proposed.max_total ?? Infinity),
    max_eta: hard.max_eta === undefined ? proposed.max_eta : Math.min(hard.max_eta, proposed.max_eta ?? Infinity),
    min_spice: hard.min_spice === undefined ? proposed.min_spice : Math.max(hard.min_spice, proposed.min_spice ?? 0),
    max_spice: hard.max_spice === undefined ? proposed.max_spice : Math.min(hard.max_spice, proposed.max_spice ?? 5),
  };
}
