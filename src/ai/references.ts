import { normalizedName } from "../commerce/policy";
import { hindiCounts, hindiOrdinals } from "./hinglish";

// Resolves what the customer is pointing at in the most recently displayed,
// numbered list or in the cart. Pure functions: no model calls, no I/O.

export type Referable = { id: string; name: string; price?: number; spice?: number };

const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
  "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth"];
const cardinals = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];

/** Optimal string alignment distance (insert, delete, substitute, swap adjacent letters). */
export function editDistance(a: string, b: string, cap = 2) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** Token equality tolerant of plurals and one or two typing mistakes in longer words. */
export function similarToken(input: string, target: string) {
  if (input === target) return true;
  if (input.endsWith("s") && input.slice(0, -1) === target) return true;
  if (target.endsWith("s") && target.slice(0, -1) === input) return true;
  if (input.length < 4 || /\d/.test(input + target)) return false;
  return editDistance(input, target) <= (input.length >= 8 ? 2 : 1);
}

const numberWords = new Set([...cardinals, "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred", "seconds", "minutes"]);

function ordinalIndex(word: string): number | undefined {
  const exact = ordinals.indexOf(word);
  if (exact >= 0) return exact + 1;
  if (hindiOrdinals[word]) return hindiOrdinals[word];
  const digits = /^(\d{1,2})(?:st|nd|rd|th)$/.exec(word);
  if (digits) return Number(digits[1]);
  if (word.length >= 5 && !numberWords.has(word)) {
    const close = ordinals.findIndex((ordinal) => editDistance(word, ordinal) <= 1);
    if (close >= 0) return close + 1;
  }
  return undefined;
}

function countValue(word: string): number | undefined {
  if (/^\d{1,2}$/.test(word)) return Number(word);
  const index = cardinals.indexOf(word);
  return index >= 0 ? index + 1 : hindiCounts[word];
}

/**
 * Positions mentioned in a phrase, 1-based, in the order spoken. Supports
 * "first", "1st", "2nd one", "option 3", "number four", "#5", "no. 2" and
 * "the second and fourth". Returns [] when no position is mentioned.
 */
export function mentionedPositions(text: string): number[] {
  const words = text.toLowerCase().replace(/#\s*(\d)/g, "number $1").replace(/\bno\.\s*(\d)/g, "number $1")
    .match(/[a-z0-9]+/g) ?? [];
  const positions: number[] = [];
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    // "pehle" alone is also "earlier"; only "pehle wala" points at option one.
    if (word === "pehle" && /^wal[aei]$/.test(words[index + 1] ?? "")) { positions.push(1); continue; }
    const ordinal = ordinalIndex(word);
    if (ordinal !== undefined) { positions.push(ordinal); continue; }
    if (/^(?:option|number|item|card|choice|dish)$/.test(word) && words[index + 1]) {
      const value = countValue(words[index + 1]);
      if (value !== undefined) { positions.push(value); index++; continue; }
    }
    // Hinglish puts the number first: "do number wala" is option two, never two servings.
    if (words[index + 1] === "number" && !/^(?:option|item|card|choice|dish)$/.test(words[index - 1] ?? "")) {
      const value = countValue(word);
      if (value !== undefined) { positions.push(value); index++; }
    }
  }
  return positions;
}

export type Resolution =
  | { kind: "found"; ids: string[] }
  | { kind: "ambiguous"; ids: string[]; latest?: true }
  | { kind: "out_of_range"; position: number; size: number }
  | { kind: "none" };

const fillers = /\b(?:the|a|an|that|this|those|these|one|ones|option|options|item|items|dish|dishes|please|pls|plz|of|from|to|my|cart|basket|for|me|i|want|like|would|choice|card|order|it)\b/g;

// A position inside the latest revealed batch: "the first of the new ones", "naye wale mein se pehla".
const batchWords = /\b(?:new|newer|newest|latest|recent|recently|just (?:added|shown|loaded)|(?:last|next) (?:batch|set|page|lot|few|ones)|naye|naya|nayi|abhi wal[aei])\b/;
const lastWords = /\b(?:last|final|bottom|aakhri|akhri|aakhiri)\b/;
const notLast = /\blast (?:order|time|week|night|batch|set|page|lot|few)\b/;

/**
 * Resolve a reference phrase against an ordered list the customer can see. Plain ordinals use
 * the stable displayed numbering; a position qualified by the newest batch counts from
 * `batchStart`, the first option of the latest "show more".
 */
export function resolveIn(phrase: string, items: Referable[], context: { focus?: string | null; batchStart?: number } = {}): Resolution {
  const text = phrase.toLowerCase().trim();
  if (!items.length) return { kind: "none" };
  let positions = mentionedPositions(text);
  const start = context.batchStart ?? 1;
  if (positions.length && start > 1 && batchWords.test(text)) positions = positions.map((position) => start + position - 1);
  if (lastWords.test(text) && !notLast.test(text)) positions.push(items.length);
  else if (!positions.length && /\b(?:latest|newest|most recent)\b/.test(text) && !/\b(?:ones|options|batch|dishes)\b/.test(text)) {
    // "The latest one" can mean the last option shown, the first of a newly revealed batch, or the
    // dish touched last. One distinct reading resolves; several are returned for one question.
    const readings = [...new Set([items[items.length - 1].id, ...(start > 1 && start <= items.length ? [items[start - 1].id] : []),
      ...(context.focus && items.some((item) => item.id === context.focus) ? [context.focus] : [])])];
    if (readings.length > 1) return { kind: "ambiguous", ids: readings, latest: true };
    positions.push(items.length);
  }
  if (positions.length) {
    const bad = positions.find((position) => position < 1 || position > items.length);
    if (bad !== undefined) return { kind: "out_of_range", position: bad, size: items.length };
    const ids = [...new Set(positions.map((position) => items[position - 1].id))];
    if (ids.length > 1 && /\b(?:or|ya|either)\b/.test(text)) return { kind: "ambiguous", ids };
    return { kind: "found", ids };
  }
  if (/\b(?:both|the two of them|both of them)\b/.test(text)) {
    return items.length === 2 ? { kind: "found", ids: items.map((item) => item.id) } : { kind: "ambiguous", ids: items.map((item) => item.id) };
  }
  const pick = (score: (item: Referable) => number | undefined, highest: boolean): Resolution => {
    const scored = items.filter((item) => score(item) !== undefined);
    if (scored.length < 2) return { kind: "none" };
    const best = highest ? Math.max(...scored.map((item) => score(item)!)) : Math.min(...scored.map((item) => score(item)!));
    const winners = scored.filter((item) => score(item) === best);
    return winners.length === 1 ? { kind: "found", ids: [winners[0].id] } : { kind: "ambiguous", ids: winners.map((item) => item.id) };
  };
  if (/\b(?:cheaper|cheapest|less expensive|least expensive|lower[- ]priced|lowest[- ]priced|budget one)\b/.test(text)) return pick((item) => item.price, false);
  if (/\b(?:pricier|priciest|more expensive|most expensive|costlier|costliest)\b/.test(text)) return pick((item) => item.price, true);
  if (/\b(?:spicier|spiciest|hotter|hottest|more spicy|most spicy)\b/.test(text) && /\b(?:the|one|option)\b/.test(text)) return pick((item) => item.spice, true);
  if (/\b(?:milder|mildest|less spicy|least spicy)\b/.test(text) && /\b(?:the\s+\w+\s+one|the (?:milder|mildest)|(?:milder|mildest) one|least spicy)\b/.test(text)) {
    return pick((item) => item.spice, false);
  }
  if (/\b(?:the )?other (?:one|option|dish)\b/.test(text) || /^(?:the )?other$/.test(text)) {
    if (items.length === 2 && context.focus && items.some((item) => item.id === context.focus)) {
      return { kind: "found", ids: items.filter((item) => item.id !== context.focus).map((item) => item.id) };
    }
    return { kind: "ambiguous", ids: items.map((item) => item.id) };
  }
  const id = /\b(d\d{4})\b/i.exec(text)?.[1]?.toUpperCase();
  if (id) return items.some((item) => item.id === id) ? { kind: "found", ids: [id] } : { kind: "none" };
  const words = normalizedName(text).replace(fillers, " ").split(/\s+/).filter(Boolean);
  if (!words.length) return { kind: "none" };
  const exact = items.filter((item) => normalizedName(item.name) === words.join(" "));
  if (exact.length === 1) return { kind: "found", ids: [exact[0].id] };
  const matches = items.filter((item) => {
    const tokens = normalizedName(item.name).split(" ");
    return words.every((word) => tokens.some((token) => similarToken(word, token)));
  });
  if (matches.length === 1) return { kind: "found", ids: [matches[0].id] };
  if (matches.length > 1) {
    // Several variants share the words. Treat identical dishes as one choice only when the IDs are equal.
    const ids = [...new Set(matches.map((item) => item.id))];
    return ids.length === 1 ? { kind: "found", ids } : { kind: "ambiguous", ids };
  }
  return { kind: "none" };
}

/** True when the phrase only points at something already in focus ("it", "that", "this one"). */
export function isPronoun(phrase: string) {
  return /^(?:it|that|this|them|that one|this one|the same|same|the dish|that dish|this dish|the item|my order|the quantity|)$/i
    .test(phrase.trim().replace(/[.!?]+$/, ""));
}
