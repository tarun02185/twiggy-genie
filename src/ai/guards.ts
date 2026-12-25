import { editIntent } from "./turn-intent";

// Independent checks of the customer's original words (P07.7 step 5). They run in both
// languages and with every provider, and only ever make Genie more conservative: a model
// proposal that disagrees with a condition, a negation or a quantity-versus-ordinal reading
// leaves the cart unchanged and asks one focused question.

export type Condition = { max_total: number };

// "If available" restates what every eligible offer already guarantees; it is not a condition to check.
const benign = /\b(?:if|agar)\s+(?:it'?s\s+|its\s+|they'?re\s+|it is\s+)?(?:available|possible|open|in stock|mil jaye|mil sake|ho sake)\b/gi;

/** A condition that changes whether an action should happen at all. */
export const hasCondition = (text: string) =>
  /\b(?:if|unless|only if|as long as|provided|agar|jab tak|warna|tabhi)\b/i.test(text.replace(/[’]/g, "'").replace(benign, " "));

/** Negation that scopes a quantity or the action itself ("don't add", "not two", "do mat karna", "do nahi"). */
export function quantityNegation(text: string) {
  const clean = text.replace(/[’]/g, "'");
  return /\b(?:don'?t|do not|never|mat)\b/i.test(clean)
    || /\bnot\s+(?:\d|one|two|three|four|five|six|add|make|change|set|order|put|remove|increase|reduce)\b/i.test(clean)
    || /\b(?:\d{1,2}|one|two|three|four|five|ek|do|teen|chaar|char|paanch)\s+(?:nahi|nahin|nhi)\b/i.test(clean);
}

/** Words the customer explicitly excluded: "no dosa", "without onion", "dosa nahi", "bina pyaaz". */
export function negatedWords(text: string) {
  const found = new Set<string>();
  const clean = text.toLowerCase();
  for (const match of clean.matchAll(/\b(?:no|not|without|except|skip|anything but|other than|apart from|bina)\s+(?:any\s+|more\s+)?([a-z]+)(?:\s+([a-z]+))?/g)) {
    for (const word of [match[1], match[2]]) if (word) found.add(word.replace(/s$/, ""));
  }
  for (const match of clean.matchAll(/\b([a-z]+)\s+(?:nahi|nahin|nhi|mat|ke bina|ke alawa|ke siwa)\b/g)) found.add(match[1].replace(/s$/, ""));
  return found;
}

/** True when a proposed search term is something the message says not to have. */
export function contradictsNegation(text: string, query: string | undefined) {
  if (!query) return false;
  const negated = negatedWords(text);
  return query.toLowerCase().split(/\s+/).some((word) => negated.has(word.replace(/s$/, "")));
}

type Edit = NonNullable<ReturnType<typeof editIntent>>;

/**
 * "make it two if the total stays under ₹500" / "if it's within 500, add one more":
 * the edit and its one-off maximum. "unparsed" when a condition is present but cannot be
 * read with certainty; null when there is no condition.
 */
export function englishCondition(text: string): { edit: Edit; condition: Condition } | "unparsed" | null {
  const clean = text.trim().replace(/[’]/g, "'").replace(/[.!?]+$/, "");
  if (!/\b(?:if|unless|as long as|provided)\b/i.test(clean)) return null;
  if (/\b(?:unless|as long as|provided)\b/i.test(clean)) return "unparsed";
  const amount = "(?:₹|rs\\.?|inr)?\\s*(\\d{1,7}(?:,\\d{3})*)(?:\\s*(?:rupees|rs|inr))?";
  const bound = "(under|below|less than|within|up to|upto|at most|no more than)";
  const subject = "(?:(?:the )?(?:total|bill|cart|order|price|it|that|everything)(?:'s| is| stays| remains| comes to| would be| will be| would stay| costs?| ends up)?\\s+)?";
  const trailing = new RegExp("^(.+?),?\\s+(?:but )?(?:only )?if\\s+" + subject + bound + "\\s*" + amount + "$", "i").exec(clean);
  const leading = new RegExp("^(?:only )?if\\s+" + subject + bound + "\\s*" + amount + ",?\\s+(?:then\\s+)?(.+)$", "i").exec(clean);
  const parts = trailing ? { edit: trailing[1], word: trailing[2], raw: trailing[3] } : leading ? { edit: leading[3], word: leading[1], raw: leading[2] } : null;
  if (!parts) return "unparsed";
  const edit = editIntent(parts.edit);
  if (!edit || !["set", "increment", "double", "decrement", "add"].includes(edit.action)) return "unparsed";
  const value = Number(parts.raw.replace(/,/g, ""));
  const max = value - (/^(?:under|below|less than)$/i.test(parts.word) ? 1 : 0);
  if (!Number.isSafeInteger(value) || max < 0) return "unparsed";
  return { edit, condition: { max_total: max } };
}

const countWords: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
};

/** True when the customer's own words state this quantity, as digits or a number word. */
export function mentionsCount(text: string, quantity: number) {
  const words = text.toLowerCase().replace(/[₹,]/g, " ").match(/[a-z]+|\d+/g) ?? [];
  return words.some((word) => (/^\d+$/.test(word) ? Number(word) : countWords[word]) === quantity);
}

/** "One more", "aur", "extra": an increase, never a new absolute quantity. */
export const incrementCue = (text: string) => /\b(?:more|another|extra|additional|aur|zyada|ek aur)\b/i.test(text);

/**
 * Independent check of a model-read conditional limit (P07.7). The model may read any natural
 * wording, but its limit is used only when it matches an amount the customer actually wrote and
 * the proposal limits nothing but the total. The result never exceeds the stated amount, and a
 * "below"/"kam" wording is strict. Inverted conditions ("unless", "warna") are never accepted.
 */
export function checkedCondition(text: string, proposed: Record<string, unknown>): Condition | null {
  const keys = Object.entries(proposed).filter(([, value]) => value !== undefined && value !== null && !(Array.isArray(value) && !value.length)).map(([key]) => key);
  const limit = proposed.max_total;
  if (keys.length !== 1 || typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 0) return null;
  if (/\b(?:unless|warna|varna|otherwise)\b/i.test(text)) return null;
  const amounts = [...text.replace(/(\d),(?=\d{3}\b)/g, "$1").matchAll(/\d{1,7}/g)].map((match) => Number(match[0]));
  const stated = [...new Set(amounts.filter((amount) => amount === limit || amount === limit + 1))];
  if (stated.length !== 1) return null;
  // "At or below", "or less", "at most" include the amount even though they contain "below"/"less".
  const inclusive = /\b(?:at or below|or below|or under|or less|at most|up to|upto|no more than|not more than|tak)\b/i.test(text);
  const strict = !inclusive && /\b(?:under|below|less than|lower than|beneath|kam|neeche|niche)\b/i.test(text);
  return { max_total: Math.min(limit, strict ? stated[0] - 1 : stated[0]) };
}

/**
 * The action part of a conditional sentence, so negation inside the condition ("as long as I don't
 * pay more than 500", "agar 500 se upar na jaye") is not read as negating the action itself.
 */
export function actionClause(text: string) {
  const clean = text.replace(/[’]/g, "'");
  const marker = /\b(?:only if|if|as long as|so long as|provided(?: that)?|agar|jab tak)\b/i.exec(clean);
  if (!marker) return clean;
  const before = clean.slice(0, marker.index);
  if (before.replace(/\b(?:but|and|only|please)\b|[,\s]/gi, "")) return before;
  const rest = clean.slice(marker.index + marker[0].length);
  const then = /,\s*(?:then\s+)?|\s(?:then|to|toh|tab)\s/i.exec(rest);
  return then ? rest.slice(then.index + then[0].length) : "";
}

/** The action clause without politeness and joining words, ready for the deterministic parsers. */
export function bareAction(clause: string) {
  return clause.trim()
    .replace(/(?:[\s,;]+|\b(?:but|and|only|please|pls|then|so)\b)+$/i, "")
    .replace(/^(?:(?:fine|okay|ok|alright|actually|well|so|then|please|could you|can you|would you|will you|just)[,\s]+)+/i, "")
    .trim();
}
