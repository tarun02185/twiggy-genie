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
