import type { Filters } from "../contracts/discovery";
import type { Allergen, Diet } from "../contracts/identity";

// Deterministic interpretation of common follow-ups and natural reply text.
// Anything not recognized here falls through to the validated model proposal.

const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const money = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

export const rupees = (amount: number) => "₹" + money.format(amount);
export const countWord = (count: number) => words[count] ?? String(count);
export function quantityOf(count: number, name: string) {
  return count === 1 ? "one " + name : countWord(count) + " × " + name;
}
export function pluralize(count: number, singular: string, plural = singular + "s") {
  return countWord(count) + " " + (count === 1 ? singular : plural);
}
export function joinWords(items: string[]) {
  return items.length <= 1 ? items.join("") : items.slice(0, -1).join(", ") + " and " + items.at(-1);
}

const dietLabel: Record<Diet, string> = { jain: "Jain", veg: "vegetarian", eggetarian: "eggetarian", nonveg: "" };
const allergenLabel: Record<Allergen, string> = {
  peanut: "peanuts", tree_nut: "tree nuts", dairy: "dairy", egg: "egg", gluten: "gluten", soy: "soy", shellfish: "shellfish",
};

/** Human summary of the restrictions that are actually applied, e.g. "Jain, no gluten or peanuts, under ₹300". */
export function restrictionSummary(profile: { diet: Diet; allergens: Allergen[] }, hard: Filters) {
  const order: Diet[] = ["jain", "veg", "eggetarian", "nonveg"];
  const diet = order[Math.min(order.indexOf(profile.diet), hard.diet ? order.indexOf(hard.diet) : 3)];
  const parts: string[] = [];
  if (dietLabel[diet]) parts.push(dietLabel[diet]);
  const avoid = [...new Set([...profile.allergens, ...(hard.avoid ?? [])])].map((allergen) => allergenLabel[allergen]);
  if (avoid.length) parts.push("no " + joinWords(avoid).replace(/ and /, " or "));
  if (hard.max_total !== undefined) parts.push("up to " + rupees(hard.max_total));
  if (hard.max_price !== undefined) parts.push("up to " + rupees(hard.max_price) + " a dish");
  if (hard.max_eta !== undefined) parts.push("within " + hard.max_eta + " min");
  if (hard.cuisine) parts.push(hard.cuisine);
  return parts.join(", ");
}

export type BudgetIntent =
  | { kind: "set"; key: "max_total" | "max_price"; amount: number }
  | { kind: "remove"; keys: ("max_total" | "max_price")[] };

const amount = "(?:₹|rs\\.?|inr)?\\s*(\\d{1,7}(?:,\\d{3})*)\\s*(?:rupees|rs|inr)?";

/**
 * Explicit budget revisions such as "increase my budget to 600", "I can spend 500
 * instead", "remove the budget for this order", "keep it below 250 per item" or
 * "forget the earlier price limit". Never touches diet or allergen rules.
 */
export function budgetIntent(text: string): BudgetIntent | null {
  const clean = text.toLowerCase().replace(/[’']/g, "'").trim();
  if (/\b(?:don'?t|do not|never|mat)\s+(?:ever\s+)?(?:increase|raise|change|bump|extend|set|update|remove|drop|clear|forget|ignore|lift|cancel)\b/.test(clean)) return null;
  const perItem = /\b(?:per (?:item|dish|plate|serving|portion)|each|a dish|per unit|apiece)\b/.test(clean);
  if (/\b(?:remove|drop|clear|forget|ignore|lift|scrap|cancel|get rid of|no longer need|don't need|do not need)\b.{0,25}\b(?:budget|price limit|spending limit|price cap|limit|cap)\b/.test(clean)
    || /^(?:no|without (?:a|any)) (?:budget|price limit|limit)\b/.test(clean) || /\bbudget (?:doesn't|does not|don't) matter\b/.test(clean)) {
    if (/\b(?:time|delivery|eta|minutes?)\b/.test(clean)) return null;
    return { kind: "remove", keys: /\bprice limit|price cap\b/.test(clean) || !/\bper (?:item|dish)\b/.test(clean) ? ["max_total", "max_price"] : ["max_price"] };
  }
  const value = (match: RegExpExecArray | null) => match ? Number(match[1].replace(/,/g, "")) : undefined;
  const raise = value(new RegExp("\\b(?:increase|raise|bump|up|extend|change|set|make|update|move|put)\\s+(?:up\\s+)?(?:my|the|our|this|that)?\\s*(?:order'?s?\\s+)?(?:budget|limit|price limit|spending limit|cap|max(?:imum)?)\\s*(?:up\\s+)?(?:to|at|as|=|for)?\\s*" + amount).exec(clean))
    ?? value(new RegExp("\\b(?:i|we) (?:can|could|will|am happy to|'m happy to|am ok to|'m ok to|don't mind to|can afford to)\\s*(?:spend|pay|afford|do|go(?: up)? to|stretch to)\\s*(?:up to|upto|till|until)?\\s*" + amount).exec(clean))
    ?? value(new RegExp("\\b(?:my |the |new )?(?:budget|limit) (?:is|of|=|now|will be|should be|can be)\\s*(?:now\\s*)?" + amount).exec(clean))
    ?? value(new RegExp("^(?:make it|let's say|lets say|say)\\s+" + amount + "\\s*(?:instead|budget|limit)\\b").exec(clean));
  if (raise !== undefined && Number.isSafeInteger(raise)) return { kind: "set", key: perItem ? "max_price" : "max_total", amount: raise };
  const below = new RegExp("\\b(?:keep|stay|keep it|keep everything|keep each|everything|each dish|dishes)\\b.{0,20}\\b(under|below|less than|within|up to|upto|at most|max)\\s*" + amount).exec(clean);
  if (below && !/^\s*min(?:ute)?s?\b/.test(clean.slice(below.index + below[0].length))) {
    const limit = Number(below[2].replace(/,/g, "")) - (/^(?:under|below|less than)$/.test(below[1]) ? 1 : 0);
    if (limit >= 0) return { kind: "set", key: perItem ? "max_price" : "max_total", amount: limit };
  }
  return null;
}

export type Refinement = { kind: "less_spicy" | "spicier" | "cheaper" | "similar" | "different" };

/** Relative adjustments to whatever is currently being discussed. */
export function refinement(text: string): Refinement | null {
  const clean = text.toLowerCase();
  // Hinglish forms: "kam teekha", "halka teekha", "zyada teekha", "sasta wala", "isi jaisa".
  if (/\b(?:less spicy|less hot|milder|not as spicy|lower spice|mild(?:er)? one|something mild|tone (?:it|the spice) down|kam (?:teekha|tikha|teekhi|spicy|mirch)|halk[ai] (?:teekha|tikha|teekhi|spicy|mirch)|(?:zyada|jyada|bahut|itna) (?:teekha|tikha|teekhi|spicy) (?:nahi|nahin|mat|na))\b/.test(clean)) return { kind: "less_spicy" };
  // "Halka" alone means light (not heavy), not milder; a negated "zyada teekha nahi" is milder, above.
  if (/\b(?:spicier|more spicy|hotter|more heat|extra spicy|(?:zyada|jyada|aur) (?:teekha|tikha|teekhi|spicy)(?! (?:nahi|nahin|mat|na)\b))\b/.test(clean)) return { kind: "spicier" };
  if (/\b(?:cheaper|less expensive|lower price|more affordable|budget friendly|cheaper ones?|sasta|saste|sasti|kam (?:daam|price|keemat) (?:wala|wale|wali))\b/.test(clean)) return { kind: "cheaper" };
  if (/\b(?:similar|something like|options like|like (?:the|that|this)|same kind|same type|(?:isi|usi|iske|uske) jais[aei]|aisa hi|waisa hi)\b/.test(clean)) return { kind: "similar" };
  return null;
}

export const escapeIntent = /^(?:(?:no,?\s*)?(?:cancel|stop|never ?mind|nevermind|forget (?:it|that|about it)|leave it|skip (?:it|that)|keep (?:it|the current (?:one|dish|item)|my (?:current )?(?:cart|dish|item)|what i have|the (?:original|old) (?:one|dish))|don't (?:replace|swap|change) (?:it|anything)|no change|cancel (?:the )?(?:replacement|swap|that))(?: please)?)[.!]?$/i;
export const moreIntent = /^(?:(?:please |can you |could you )?(?:show|give|see|load|list)(?: me)? (?:some |a few )?(?:more|other|another|different|the next|next)(?: \w+)?(?: options| dishes| choices| results| ones| restaurants)?|more(?: options| please)?|any(?:thing| other)? (?:else|more)\??|what else(?: is there)?|next(?: page)?|show more)[.!?]?$/i;
export const backIntent = /\b(?:go back|back to|previous|earlier|last) (?:to )?(?:the )?(?:previous |earlier |last |first |original )?(?:options|list|results|recommendations|suggestions|dishes|choices)\b|\b(?:show|see) (?:the )?(?:previous|earlier|original) (?:options|list|results|dishes)(?: again)?\b/i;
export const compareIntent = /^(?:please )?(?:compare|difference between|what(?:'s| is) the difference between|which is better[,:]?)\b/i;

const descriptive = new Set(["something", "anything", "dish", "dishes", "food", "meal", "item", "comforting", "comfort", "tasty", "nice",
  "good", "great", "delicious", "yummy", "hearty", "filling", "quick", "light", "heavy", "spicy", "mild", "hot", "healthy", "fresh",
  "craving", "crave", "some", "a", "an", "the", "with", "of", "for", "me", "please", "really", "very", "kind", "type", "style", "lovely",
  "proper", "simple", "warm", "fancy", "cheap", "cheaper", "affordable", "best", "top", "popular", "option", "options",
  // A named meal is a ranking preference (prefer.meal), never a dish name to match.
  "breakfast", "lunch", "dinner", "supper", "snack", "snacks", "idea", "ideas", "suggestion", "suggestions", "today", "tonight",
  // Restaurant-level phrasing: "restaurants serving dosa" searches for dosa.
  "restaurant", "restaurants", "place", "places", "outlet", "outlets", "eatery", "eateries", "joint", "joints", "serving", "serve", "serves",
  "selling", "sell", "sells", "offering", "offer", "offers", "that", "which", "where", "near", "nearby", "having", "has", "have",
  // Diet and restriction words are hard filters, never dish names (P09-R2: "light jain lunch" searched "jain").
  // "veg" stays: dish names such as "Veg Dum Biryani" contain it.
  "jain", "vegetarian", "vegan", "eggetarian", "nonveg", "free", "gluten", "dairy", "lactose", "allergy", "allergic"]);

/** Keep the food words of a model-proposed query: "paneer comforting dish" → "paneer". */
export function foodTerms(query: string | undefined) {
  if (!query) return undefined;
  // Connectors and chatter left over from descriptive phrasing ("warm and filling, not heavy") are never food.
  const kept = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word && !descriptive.has(word) && !chatter.has(word) && !connectors.has(word));
  return kept.length ? kept.join(" ") : undefined;
}

const connectors = new Set(["but", "with", "without", "for", "a", "an", "the", "of", "very", "really", "quite", "no", "nor", "yet", "also", "aur", "ya", "bhi", "nahi"]);
const chatter = new Set(["i", "im", "i'm", "m", "me", "my", "we", "us", "our", "you", "your", "it", "is", "am", "are", "be", "to", "and", "or",
  "want", "wanna", "would", "like", "love", "feel", "feeling", "need", "have", "having", "eat", "eating", "get", "order", "show", "find",
  "give", "today", "tonight", "now", "just", "maybe", "in", "mood", "on", "at", "can", "could", "please", "pls", "hungry", "so", "that",
  "something", "anything", "dinner", "lunch", "breakfast", "snack", "lot", "bit", "little", "not", "too", "make", "do", "what"]);

/** Candidate food words from free text when the model proposes none; only used if a search confirms them. */
export function foodWordsFromText(text: string) {
  const words = text.toLowerCase().replace(/[’']/g, "'").split(/[^\p{L}\p{N}']+/u).filter((word) => word && !chatter.has(word));
  return foodTerms(words.join(" "));
}

/**
 * A category the customer named in their own words, searched when neither the parser nor the model
 * produced dish words (P09-R6: "a dessert under 150" lost "dessert" and showed street food). The
 * search verifies it against cuisines, so an unmatched category yields an honest "couldn't find".
 */
export function categoryQuery(text: string): string | undefined {
  return /\b(?:desserts?|sweets|sweet dish(?:es)?|mithai(?:s)?)\b/i.test(text) ? "dessert" : undefined;
}
