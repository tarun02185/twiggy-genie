import type { Filters } from "../contracts/discovery";
import type { Allergen, Diet } from "../contracts/identity";

export function safeUserText(text: string, address: string | null): string {
  let value = text;
  if (address) {
    const escaped = address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    value = value.replace(new RegExp(escaped, "gi"), "[address]");
  }
  return value
    .replace(/\b(?:gsk_|tg_[a-z]+_)[A-Za-z0-9_-]+/gi, "[credential]")
    // Google API keys, now that Gemini is a configured provider (P07.7).
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, "[credential]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "[credential]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email]")
    .replace(/\b(?:deliver(?:y)? to|my address is|send it to)\s+[^\n.!?]+/gi, "[address]")
    .replace(/https?:\/\/[^\s]+/gi, "[link]");
}

const dietOrder: Diet[] = ["jain", "veg", "eggetarian", "nonveg"];
const restrictions: [RegExp, Allergen][] = [
  [/^(?:peanuts?|moongfali|mungfali|moongphali|moong phali)\b/i, "peanut"], [/^(?:tree[\s_-]*nuts?|kaju|badam|akhrot|pista)\b/i, "tree_nut"],
  [/^(?:dairy|milk|doodh)\b/i, "dairy"], [/^(?:eggs?|anda|ande|anday)\b/i, "egg"], [/^gluten\b/i, "gluten"], [/^soy\b/i, "soy"], [/^shellfish\b/i, "shellfish"],
];
// Hinglish puts the restriction after the word: "moongfali nahi", "nuts se allergy hai".
const hinglishAvoid = /\b((?:tree[ -])?[a-z]+)\s+(?:nahi|nahin|nhi|mat|ke bina|se allergy|se allergic|ki allergy|allergy)\b/gi;
export const spicyWords = /\b(?:spicy|teekha|tikha|teekhi|tikhi|teekhe|masaledar|mirchi wala)\b/i;
// Negation keeps its scope: "not too spicy", "isn't very spicy", "zyada teekha nahi" are milder, never spicy.
const milderWords = /\b(?:less|not|non|isn'?t|aren'?t|never|nothing)(?:[ -](?:too|very|so|that|overly|really))?[ -]spicy\b|\b(?:kam|halka|halki|thoda kam) (?:teekha|tikha|teekhi|spicy|mirch)\b|\b(?:zyada|jyada|bahut|itna|jyaada) (?:teekha|tikha|teekhi|spicy)\s+(?:nahi|nahin|nhi|mat|na)\b|\bteekha (?:nahi|nahin|mat)\b/i;

type PriceWords = Partial<Record<"max_price" | "max_total", number>>;

export function discoveryConstraints(text: string): { hard: Filters; clarify?: string; priceWords?: PriceWords } {
  const priceWords: PriceWords = {};
  function price(key: keyof PriceWords, amount: number, limit: number) {
    if (limit < (hard[key] ?? Infinity)) {
      hard[key] = limit;
      priceWords[key] = amount;
    }
  }
  const hard: Filters = {};
  let clarify: string | undefined;
  const avoid = new Set<Allergen>();
  // Keep comma-separated allergens in the same exclusion list. A subsequent
  // independent clause ("I am vegetarian", "under 300") ends that list.
  const clauses = text.replace(/,\s*(?=(?:and\s+)?(?:i\b|we\b|under\b|within\b|up to\b|arriv|deliver|with\b|no\b|avoid\b))/gi, "; ");
  const exclusions = /\b(?:no|without|avoid(?:ing)?|allergic to|bina)\s+([^.!?;]+)/gi;
  for (const constraint of clauses.matchAll(exclusions)) {
    const terms = constraint[1].split(/\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+/i).filter(Boolean);
    for (const term of terms) {
      const match = restrictions.find(([pattern]) => pattern.test(term));
      if (match) avoid.add(match[1]);
      else if (/^nuts?\b/i.test(term)) clarify = "Do you avoid peanuts, tree nuts, or both?";
      else clarify ??= "Which ingredient should I avoid?";
    }
  }
  for (const match of text.matchAll(hinglishAvoid)) {
    // Only a known allergen counts; "dosa nahi" is a dish exclusion handled elsewhere.
    const allergen = restrictions.find(([pattern]) => pattern.test(match[1]))?.[1];
    if (allergen) avoid.add(allergen);
    else if (/^nuts?$/i.test(match[1])) clarify = "Do you avoid peanuts, tree nuts, or both?";
  }
  for (const match of text.matchAll(/\b(tree[ -]nuts?|[a-z]+)[- ]free\b/gi)) {
    const allergen = restrictions.find(([pattern]) => pattern.test(match[1]))?.[1];
    if (allergen) avoid.add(allergen);
    else clarify ??= "Which ingredient should I avoid?";
  }
  if (avoid.size) hard.avoid = [...avoid];

  const hasNonveg = /\bnon[ -]?(?:veg|vegetarian)\b/i.test(text);
  if (/\bjain\b/i.test(text)) hard.diet = "jain";
  else if (!hasNonveg && /\b(?:vegetarian|veg)\b/i.test(text)) hard.diet = "veg";
  else if (/\beggetarian\b/i.test(text)) hard.diet = "eggetarian";
  else if (hasNonveg) hard.diet = "nonveg";

  const budgetPattern = /\b(under|below|less than|up to|within|at most|budget(?: of| to)?)[\s:]+(₹\s*|INR\s*|Rs\.?\s*)?(\d+(?:,\d{3})*)(?!\d|[.,]\d)(?=\s|[.!?,]|$)/gi;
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
      const unit = /^\s*(?:rupees?\s+)?(?:each|per (?:item|dish|plate|serving|portion|unit)|apiece|a dish)\b/i.test(after);
      price(unit ? "max_price" : "max_total", amount, limit);
    }
  }
  // Hinglish bounds follow the amount: "₹300 se kam" is at most ₹299, "₹300 tak" and "300 ke andar" at most ₹300.
  const hinglishBound = /(?:₹\s*|\bINR\s*|\bRs\.?\s*|\b)(\d+(?:,\d{3})*)(?!\d|[.,]\d)\s*(?:(rupaye|rupay|rupees?|rs)\s+|(min(?:ute)?s?)\s+)?(se kam|se neeche|ke neeche|ke andar|tak|se zyada nahi)\b/gi;
  for (const match of text.matchAll(hinglishBound)) {
    const amount = Number(match[1].replace(/,/g, ""));
    const limit = amount - (/^(?:se kam|se neeche|ke neeche)$/i.test(match[4]) ? 1 : 0);
    if (!Number.isSafeInteger(amount) || limit < 0) return { hard, clarify: "What budget or delivery time would work for you?" };
    if (match[3]) {
      if (limit < 1 || limit > 240) return { hard, clarify: "What delivery time in minutes works for you?" };
      hard.max_eta = Math.min(hard.max_eta ?? limit, limit);
    } else price("max_total", amount, limit);
  }
  const arrival = /\b(?:arriv(?:e|es|ing)\s+in|delivery\s+in)\s+(\d+)\s*min(?:ute)?s?\b/gi;
  for (const match of text.matchAll(arrival)) {
    const minutes = Number(match[1]);
    if (minutes < 1 || minutes > 240) return { hard, clarify: "What delivery time in minutes works for you?" };
    hard.max_eta = Math.min(hard.max_eta ?? minutes, minutes);
  }
  if (/(?:₹\s*|\bINR\s*|\bRs\.?\s*)\d+\.\d/i.test(text)) return { hard, clarify: "What is your budget in whole rupees?" };
  if (spicyWords.test(text) && !milderWords.test(text)) hard.min_spice = 4;
  if (/\b(?:not|non)[ -]spicy\b/i.test(text)) hard.max_spice = 1;
  return { hard, ...(clarify && { clarify }), ...(Object.keys(priceWords).length && { priceWords }) };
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

const limitKeys = ["max_eta", "max_total", "max_price", "min_spice", "max_spice"] as const;

/**
 * Reconciles the model's proposed numeric limits with the ones parsed from the customer's own
 * words, which always win. "Under 350" is parsed as at most ₹349; a model that reads the same
 * words as 350 (as a total or a per-dish price) agrees, so its copy is dropped. A genuine
 * disagreement is returned so the caller asks instead of guessing.
 */
export function reconcileLimits(parsed: Filters, proposed: Filters, words: PriceWords = {}): { proposal: Filters } | { conflict: (typeof limitKeys)[number] } {
  const proposal: Filters = { ...proposed };
  for (const key of limitKeys) {
    const mine = parsed[key];
    const theirs = proposal[key];
    if (theirs === undefined) continue;
    if (key === "max_total" || key === "max_price") {
      // Compare like amounts first. Only a single parsed amount can explain a
      // duplicate model reading in the other field. Never infer strictness from proximity.
      const source = mine !== undefined ? key : key === "max_total" ? "max_price" : "max_total";
      if (parsed[source] === undefined) continue;
      if (theirs !== parsed[source] && theirs !== words[source]) return { conflict: key };
      delete proposal[key];
      continue;
    }
    if (mine !== undefined && mine !== theirs) return { conflict: key };
  }
  return { proposal };
}
