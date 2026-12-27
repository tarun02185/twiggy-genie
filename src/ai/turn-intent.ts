import { dishTable } from "../commerce/dish-map";
import { normalizedName } from "../commerce/policy";

const numbers = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const numberPattern = "(\\d+|" + numbers.join("|") + ")";
function count(raw: string) {
  return /^\d+$/.test(raw) ? Number(raw) : numbers.indexOf(raw);
}

export function requestedQuantity(text: string) {
  if (/[\d][./-]\d|\b(?:under|below|budget|minutes?|instead|unless|or|if)\b/i.test(text)) return undefined;
  const values = [...text.toLowerCase().matchAll(new RegExp("\\b" + numberPattern + "\\b", "g"))];
  const quantity = values.length === 1 ? count(values[0][1]) : undefined;
  return quantity && quantity <= 50 ? quantity : undefined;
}
export const affirmative = /^(?:yes|yes please|confirm|approve|go ahead)[.!]?$/i;
export const negative = /^(?:no|no thanks|decline|keep (?:it|my cart))[.!]?$/i;
export function editIntent(text: string) {
  // Never act on part of a conditional or negated instruction: those go to the condition
  // parser or the model, then through the guards (P07.7).
  if (/\b(?:if|unless|provided|as long as|agar)\b/i.test(text) || /\b(?:not|don'?t|do not|never)\b/i.test(text.replace(/[’]/g, "'"))) return null;
  const clean = text.trim().toLowerCase().replace(/[’]/g, "'").replace(/^(?:ok(?:ay)?,? |actually,? |hmm,? |yeah,? |great,? )+/, "").replace(/^(?:please |pls |plz |can you |could you )/, "")
    .replace(/(?: please| pls| plz)?[.!?]*$/, "").trim();
  const decrement = clean.match(new RegExp("^(?:(?:remove|take off|take out|drop|minus|reduce(?: it)? by|cut) (?:one|1|a single one)(?: (?:of )?(.+?))?|one (?:less|fewer)(?: (?:of )?(.+?))?)$"));
  if (decrement) return { action: "decrement" as const, quantity: 1, ref: decrement[1] ?? decrement[2] ?? "" };
  const replaceOnly = clean.match(/^(?:swap|replace|change|switch|substitute)(?: out)? (it|this|that|this one|that one|the .+?|my .+?)(?: (?:out|instead))?$/);
  if (replaceOnly && !/ (?:for|with|to) /.test(clean)) return { action: "replace" as const, quantity: 1, ref: replaceOnly[1] };
  const select = clean.match(/^(?:(?:i'll|i will|i'd|i would|let's|lets) (?:take|have|go with|pick|choose|get)|i (?:want|choose|pick)|(?:can|could) i (?:get|have)|give me|gimme|choose|select|take|go with|pick|let me (?:get|have)|i'd like) (.+)$/);
  if (select && !/\b(?:more|extra|another)\b/.test(clean)) {
    const amount = select[1].match(new RegExp("^" + numberPattern + " (?:of )?(.+)$"));
    return { action: "add" as const, quantity: amount ? count(amount[1]) : 1, ref: amount ? amount[2] : select[1], verb: "select" as const };
  }
  // "the 2nd one", "the latest one", "the first of the new ones" (a position inside the latest batch).
  if (/^(?:the |option |number |#)?(?:\d{1,2}(?:st|nd|rd|th)?|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|latest|newest)(?: one| option| dish)?(?: (?:of|from|in|among) (?:the |these )?(?:new|newer|newest|latest|recent|next|last) ?(?:ones|options|batch|set|list|dishes|results|few)?)?$/.test(clean)) {
    return { action: "add" as const, quantity: 1, ref: clean, verb: "select" as const };
  }
  const relative = clean.match(new RegExp("^(?:add |give me |put in )?" + numberPattern + " (?:more|extra)(?: (?:of )?(.+))?$"));
  if (relative) return { action: "increment" as const, quantity: count(relative[1]), ref: relative[2] ?? "" };
  if (/^(?:add another|one more|another one|double it)$/.test(clean)) return { action: clean === "double it" ? "double" as const : "increment" as const, quantity: 1, ref: "" };
  const absolute = clean.match(new RegExp("^(?:make|set|change|update|increase|reduce) (.+?) (?:to |x )?" + numberPattern + "(?: (?:units|servings|portions))?$"));
  if (absolute) return { action: "set" as const, quantity: count(absolute[2]), ref: absolute[1] };
  const remove = clean.match(/^(?:remove|drop|take out) (.+?)(?: from (?:my|the) (?:basket|cart))?$/);
  if (remove) return { action: "remove" as const, quantity: 1, ref: remove[1] };
  const add = clean.match(new RegExp("^(?:add|put in|throw in|include) (?:"
    + numberPattern + " (?:of )?)?(.+?)(?: to (?:my|the) (?:basket|cart))?$"));
  if (add) return { action: "add" as const, quantity: add[1] ? count(add[1]) : 1, ref: add[2] };
  const swap = clean.match(/^(?:swap|replace|switch) (.+?) (?:for|with|to) (.+)$/);
  if (swap) return { action: "swap" as const, quantity: 1, ref: swap[1], replacement: swap[2] };
  return null;
}

export function resolveReference(ref: string, items: { dish_id: string; name: string }[], focus: string | null) {
  const words = normalizedName(ref).replace(/\b(?:the|that|this|option|item|one|dish|quantity|of|please)\b/g, " ").trim();
  const ordinal = ["first", "second", "third"].indexOf(words);
  if (ordinal >= 0) return items[ordinal]?.dish_id;
  if (!words || /^(?:it|them|those|these|my order)$/.test(words)) {
    return items.find((line) => line.dish_id === focus)?.dish_id ?? (items.length === 1 ? items[0].dish_id : undefined);
  }
  const found = items.filter((line) => line.dish_id.toLowerCase() === words ||
    words.split(/\s+/).every((token) => normalizedName(line.name).split(" ").includes(token)));
  return found.length === 1 ? found[0].dish_id : undefined;
}

const servingsPhrase = /\bfor\s+(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\s+(?:people|persons|pax|of us))?\b(?![.,]\d|\s*(?:minutes?|mins?|hours?|hrs?|days?|seconds?|rupees?|rs\b|inr\b))/i;

export function requestedFood(text: string) {
  const cleaned = text.trim().replace(/^(?:please |can you |could you )/i, "");
  const match = /^(order|get me|buy|i(?:'d like| would like| want)|find me|show me)\s+(.+)$/i.exec(cleaned);
  if (!match) return null;
  const object = match[2].replace(servingsPhrase, " ").split(/[,;.!?]|\s+(?:for (?:the|my|our) |under |below |within |up to |that arrives |without |with no )/i)[0].trim();
  const restaurant = /^(?:.*?\s+)?from\s+(.+)$/i.exec(object);
  const amount = object.match(new RegExp("^" + numberPattern + "\\s+", "i"));
  const food = object.slice(amount?.[0].length ?? 0).replace(/^(?:a|an|some|the)\s+/i, "");
  const generic = /^(?:something|anything|food|a meal|lunch|dinner|breakfast)\b/i.test(food);
  return {
    order: /^(order|get me|buy)$/i.test(match[1]), quantity: amount ? count(amount[1].toLowerCase()) : servingsHint(text) ?? 1,
    restaurant: restaurant?.[1].trim(), query: restaurant?.[1].trim() ?? (generic ? undefined : food),
    dish: generic ? "" : restaurant ? food.split(/\s+from\s+/i)[0].replace(/^from\s+.+$/i, "") : food,
  };
}

export function namedMatch(name: string, query: string) {
  const tokens = normalizedName(name).split(" ");
  return normalizedName(query).split(" ").every((term) => tokens.includes(term) || tokens.includes(term + "s") || (term.endsWith("s") && tokens.includes(term.slice(0, -1))));
}

// Only bypass generation when every part of the request is a name, an
// independently parsed restriction, or ordinary ordering language.
export function hasExplicitFoodIntent(text: string, food: ReturnType<typeof requestedFood>) {
  if (!food || /\b(?:not|except|unless|if|or|instead|but|maybe|might|don't)\b/i.test(text)) return false;
  let rest = text.toLowerCase().replace(/^(?:please |can you |could you )/, "")
    .replace(/^(?:order|get me|buy|i(?:'d like| would like| want)|find me|show me)\s+/, "");
  if (food.query) rest = rest.replace(food.query.toLowerCase(), " ");
  rest = rest
    .replace(/\b(?:under|below|within|up to|at most|less than|budget of)\s+(?:₹|inr|rs\.?)?\s*\d+(?:,\d{3})*(?:\s*(?:rupees?|minutes?|mins?))?\b/g, " ")
    .replace(/\b(?:arriv(?:e|es|ing) in|delivery in)\s+\d+\s*(?:minutes?|mins?)\b/g, " ")
    .replace(/\b(?:no|without|allergic to|avoid)\s+(?:peanuts?|tree nuts?|dairy|milk|eggs?|gluten|soy|shellfish)\b/g, " ")
    .replace(/\b(?:for (?:the|my|our) (?:office|team|family)|whatever they recommend)\b/g, " ")
    .replace(/\b(?:from|something|anything|spicy|vegetarian|veg|nonveg|eggetarian|jain|that|i am|i'm|and|please)\b/g, " ")
    .replace(new RegExp("^\\s*" + numberPattern + "\\b"), " ");
  if (servingsHint(text)) rest = rest.replace(servingsPhrase, " ");
  return !rest.replace(/[\s,.!?]/g, "");
}

/**
 * Servings stated as "for two", "for 3 people" or "for four of us" (P09-R4). Kept with the shown
 * choices so that picking one adds that many. One serving, durations and amounts are not hints.
 */
export function servingsHint(text: string): number | undefined {
  const match = servingsPhrase.exec(text);
  if (!match) return undefined;
  const value = count(match[1].toLowerCase());
  return value >= 2 && value <= 50 ? value : undefined;
}

const dishVocabulary = new Set(dishTable.flatMap((row) => row.base.split(/[^a-z]+/).filter(Boolean)));
const inVocabulary = (term: string) => dishVocabulary.has(term) || (term.endsWith("s") && dishVocabulary.has(term.slice(0, -1)));

/**
 * True when the query names a dish (words from the dish table) but no shown dish is named that
 * way, so the results matched only a restaurant name or cuisine and must not be presented as the
 * requested dish (P09-R5). Cuisine and category searches ("chinese", "dessert") are not dish names.
 */
export function unmatchedDishQuery(query: string | undefined, shown: string[]): boolean {
  if (!query) return false;
  const dishTerms = normalizedName(query).split(" ").filter(inVocabulary);
  if (!dishTerms.length) return false;
  return !shown.some((name) => namedMatch(name, dishTerms.join(" ")));
}
