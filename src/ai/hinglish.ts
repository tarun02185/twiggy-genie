import type { Cart } from "../contracts/discovery";

// Roman-script Hinglish (P07.7, approved bonus B1 behind ENABLE_HINGLISH). Deterministic
// handling covers only whole messages with exactly one interpretation; anything else goes
// to the model in its original wording, then through the same guards as English.

export type Locale = "en" | "hi-Latn";
const on = (value: string | undefined) => /^(?:1|true|on|yes)$/i.test(value?.trim() ?? "");
export const hinglishEnabled = () => on(process.env.ENABLE_HINGLISH);

// Function words and verbs only: food names ("aloo", "paneer", "dal") never decide the language.
// Words that are also common English ("to", "me", "do", "main", "hi", "par", "teen") are excluded.
const hindiMarkers = new Set(("hai hain ho hoga hogi tha thi karo kar karna karke kariye kijiye karein dikhao dikha dikhaiye dikhana "
  + "batao bata bataiye chahiye mujhe mera meri mere humein hume hamara aap aapka aapko kuch kya kyun kaise kaun kaunsa konsa kitna "
  + "kitne kitni nahi nahin nhi mat wala wali wale waala aur bhi mein se ka ki ke ko tak bina agar lekin magar haan haa ji theek thik "
  + "accha acha achha abhi aaj kal naya nayi naye jyada zyada kam thoda thodi bahut sabse sasta sasti saste mehenga mehengi teekha tikha "
  + "teekhi tikhi halka halki wapas hatao hata badal badlo daal daalo dalo lao lo lena mangwa mangwao mangao chalega chalo dena dijiye "
  + "dedo rakho rehne pehla pehli doosra dusra doosri dusri teesra teesri aakhri akhri liye nashta naashta jaisa jaisi andar neeche "
  + "ek paanch saat aath yeh ye woh wo isko usko iska uska sirf bas phir fir").split(" "));
const englishMarkers = new Set(("the a an is are am was were be i me my you your it this that these those of for with without under "
  + "below above some something anything please show want would could can should what which how more less than and or but from give "
  + "find get make all any just too very milder spicier cheaper instead also only like need have has there here them they we our us "
  + "let lets now today tonight again other another same much many few little not no if then okay thanks").split(" "));

/**
 * The thread language after this message. Short follow-ups ("second one", "yes", a dish name)
 * keep the established language; a clear switch or an explicit request changes it.
 */
export function detectLocale(text: string, current: Locale): Locale {
  const clean = text.toLowerCase();
  if (/\b(?:in english|english (?:mein|me|please|bolo|likho)|reply in english|speak english)\b/.test(clean)) return "en";
  if (/\b(?:hinglish|hindi)\s+(?:mein|me|main|please|bolo|likho|baat)\b|\b(?:reply|speak|talk|answer) in (?:hinglish|hindi)\b/.test(clean)) return "hi-Latn";
  let hi = 0;
  let en = 0;
  for (const word of clean.match(/[a-z]+/g) ?? []) {
    if (hindiMarkers.has(word)) hi++;
    else if (englishMarkers.has(word)) en++;
  }
  if (hi >= 1 && hi >= en) return "hi-Latn";
  if (en >= 2 && hi === 0) return "en";
  return current;
}

// ---- Numbers and positions ------------------------------------------------------------------
export const hindiCounts: Record<string, number> = {
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, chhah: 6, chah: 6, saat: 7, aath: 8, nau: 9, das: 10,
};
export const hindiOrdinals: Record<string, number> = {
  pehla: 1, pehli: 1, pahla: 1, pahli: 1, doosra: 2, dusra: 2, doosri: 2, dusri: 2, doosre: 2, dusre: 2,
  teesra: 3, tisra: 3, teesri: 3, tisri: 3, teesre: 3, chautha: 4, chauthi: 4, chouthi: 4, chauthe: 4,
  paanchva: 5, panchva: 5, paanchvan: 5, paanchvi: 5, panchvi: 5, paanchwa: 5, chhatha: 6, chhata: 6, chhathi: 6,
  saatva: 7, saatvi: 7, satva: 7, aathva: 8, aathvi: 8, nauva: 9, nauvi: 9, dasva: 10, dasvi: 10,
};
const english = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

function count(word: string): number | undefined {
  if (/^\d{1,2}$/.test(word)) return Number(word);
  const index = english.indexOf(word);
  return index >= 0 ? index + 1 : hindiCounts[word];
}

const N = "(\\d{1,2}|" + [...Object.keys(hindiCounts), ...english].join("|") + ")";
const ORD = "(" + Object.keys(hindiOrdinals).join("|") + "|pehle|\\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth|last|aakhri|akhri)";
const SET = "(?:kar do|kar dijiye|kar dena|kar de|karo|kijiye|kar)";
const ADD = "(?:add karo|add kar do|add kar dijiye|add kijiye|add kar|add|daal do|daalo|dalo|daal dijiye|de do|dedo|dijiye|lao|le lo|chahiye|order karo|order kar do|mangwa do|mangwao|mangao)";
const REMOVE = "(?:hata do|hatao|hata dijiye|hata dena|nikal do|nikalo|remove karo|remove kar do)";
const REF = "(?:(.+?) )??(?:(?:ki|ka|ke) )?(?:(?:quantity|qty) )?";
const PRONOUN = /^(?:is|isko|ise|isse|use|usko|yeh|ye|woh|wo|iski|uski|iska|uska|isi)$/;

export function normalize(text: string) {
  return text.toLowerCase().replace(/[’']/g, "").replace(/₹\s*/g, "₹ ")
    .replace(/\bkr\b/g, "kar").replace(/\b(?:kardo|krdo|kardijiye)\b/g, "kar do").replace(/\bkro\b/g, "karo")
    .replace(/\b(?:nhi|nahin|nai)\b/g, "nahi").replace(/\bme\b/g, "mein").replace(/\bdikha do\b/g, "dikhao")
    .replace(/[,.!?;:]+/g, " ").replace(/\s+/g, " ").trim()
    .replace(/^(?:(?:please|pls|plz|zara|jara|bhai|yaar)\s+)+/, "")
    .replace(/(?:\s+(?:please|pls|plz|ji|na|yaar|bhai))+$/, "").trim();
}

export type Condition = { max_total: number };
export type HinglishCommand =
  | { kind: "view_cart" }
  | { kind: "edit"; action: "set" | "increment" | "decrement" | "remove"; quantity: number; ref: string; correction?: true; condition?: Condition }
  | { kind: "add"; ref: string; quantity: number; condition?: Condition }
  | { kind: "negated" }
  | { kind: "ask_quantity" }
  | { kind: "unparsed_condition" };

const refOf = (raw: string | undefined) => {
  const value = (raw ?? "").replace(/\b(?:wala|wali|wale)$/, "").trim();
  return PRONOUN.test(value) ? "" : value;
};

function base(s: string): HinglishCommand | null {
  if (/^(?:(?:mera|meri|mere|apna) )?(?:cart|basket) (?:dikhao|dikhaiye|dikhana|batao|bataiye|check karo|kholo|dekhna hai|dekho)$/.test(s)
    || /^(?:(?:mera|apna) )?(?:cart|basket) (?:mein|ke andar) kya(?: kya)? (?:hai|hain)$/.test(s)) return { kind: "view_cart" };
  // Negation always wins over the number it scopes: "do mat karna" never sets two.
  const correction = new RegExp("^" + REF + N + " (?:nahi|mat|na) " + N + " " + SET + "$").exec(s);
  if (correction) {
    const [from, to] = [count(correction[2]), count(correction[3])];
    return from === to || !to ? { kind: "ask_quantity" } : { kind: "edit", action: "set", quantity: to, ref: refOf(correction[1]), correction: true };
  }
  if (new RegExp("^" + REF + N + " (?:mat|nahi|na) (?:karna|karo|kar|kijiye|karna hai|chahiye)$").test(s)
    || /^(?:(?:quantity|qty) )?(?:mat badlo|mat badalna|change mat karo|mat karo|mat karna|rehne do)$/.test(s)) return { kind: "negated" };
  // A visible option by its number: "do number wala add karo" adds one unit of option two.
  const BATCH = "(?:(?:naye|nayi|naya|abhi) (?:wale|wali|wala|options|list|dishes) (?:mein se|mein|ka|ki|ke) )?";
  const position = new RegExp("^" + BATCH + "(?:" + N + " number|number " + N + "|option " + N + "|" + ORD + ")( (?:wala|wali|wale|waala|vala))?(?: (?:naye|nayi|naya) (?:wala|wali|wale|mein se))?( " + ADD + ")?$").exec(s);
  if (position && (position[5] || position[6]) && !(position[4] === "pehle" && !position[5])) return { kind: "add", ref: s, quantity: 1 };
  const increment = new RegExp("^" + REF + N + " (?:aur|or|extra|zyada)(?: " + ADD + "| " + SET + ")?$").exec(s);
  if (increment) return { kind: "edit", action: "increment", quantity: count(increment[2])!, ref: refOf(increment[1]) };
  const decrement = new RegExp("^" + REF + "(?:ek|1) kam (?:karo|kar do|kijiye|kar dijiye)$").exec(s);
  if (decrement) return { kind: "edit", action: "decrement", quantity: 1, ref: refOf(decrement[1]) };
  const set = new RegExp("^" + REF + N + " " + SET + "$").exec(s);
  if (set) return { kind: "edit", action: "set", quantity: count(set[2])!, ref: refOf(set[1]) };
  const remove = new RegExp("^(.+?) " + REMOVE + "$").exec(s);
  if (remove) return { kind: "edit", action: "remove", quantity: 1, ref: refOf(remove[1]) };
  // "badal do" ends with a verb, not the number two.
  const numbers = s.replace(/\b(?:kar|badal|de|daal|hata|dikha|mangwa|bata|rakh|nikal|bhej|laga) do\b/g, " ");
  if (/\b(?:quantity|qty|kitna|kitne|kitni)\b/.test(s) && /\b(?:badal\w*|badlo|change|update|kam|zyada)\b/.test(s) && !new RegExp("\\b" + N + "\\b").test(numbers)) {
    return { kind: "ask_quantity" };
  }
  return null;
}

const AMOUNT = "(?:₹ |rs |rs\\. |inr )?(\\d{1,7}(?:,\\d{3})*)(?: (?:rupaye|rupay|rupees|rupee|rs))?";
const BOUND = "(ke andar(?: hi)?|se kam|se neeche|ke neeche|tak|se zyada nahi|se upar nahi)";
const CONDITION = new RegExp("^(?:(?:total|bill|yeh|ye|cart|sab|price|daam|kul) )*" + AMOUNT + " " + BOUND
  + "(?: (?:hai|ho|hota hai|ho to|rahe|rahta hai|aata hai|aaye|bane|banta hai|ho jaye))?$");

function condition(raw: string): Condition | null {
  const match = CONDITION.exec(raw.trim());
  if (!match) return null;
  const amount = Number(match[1].replace(/,/g, ""));
  const strict = /^(?:se kam|se neeche|ke neeche)$/.test(match[2]);
  return Number.isSafeInteger(amount) && amount - (strict ? 1 : 0) >= 0 ? { max_total: amount - (strict ? 1 : 0) } : null;
}

/**
 * A whole-message Hinglish command, or null. "Haan, lekin ..." is never assent to anything:
 * the part after the conjunction is interpreted on its own.
 */
export function hinglishCommand(text: string): HinglishCommand | null {
  let s = normalize(text).replace(/^(?:haan|haa|ha|ji|ok|okay|theek hai|thik hai|yes) (?:lekin|par|magar|but) /, "");
  if (/\b(?:unless|warna|jab tak|tabhi)\b/.test(s)) return { kind: "unparsed_condition" };
  const trailing = /^(.+?) agar (.+)$/.exec(s);
  const leading = /^agar (.+?) (?:to|toh|tab) (.+)$/.exec(s);
  if (trailing || leading) {
    const [edit, rule] = leading ? [leading[2], leading[1]] : [trailing![1], trailing![2]];
    const limit = condition(rule);
    const command = limit ? base(edit) : null;
    if (!limit || !command || (command.kind !== "edit" && command.kind !== "add") || (command.kind === "edit" && command.action === "remove")) {
      return { kind: "unparsed_condition" };
    }
    return { ...command, condition: limit };
  }
  s = s.replace(/^(?:haan|haa|ji) /, "");
  return base(s);
}

const mealWords = /\b(?:nashta|naashta|breakfast|lunch|dinner|khana|snacks?)\b/;
const notFood = new Set([...hindiMarkers, ...englishMarkers, "koi", "kuch", "acha", "achha", "badhiya", "tasty", "mast",
  "cart", "basket", "menu", "order", "orders", "list", "option", "options", "status", "review", "checkout"]);

/** "Masala dosa dikhao", "do dosa mangwa do": a named food and nothing else, handled without a model. */
export function hinglishFood(text: string): { order: boolean; quantity: number; query: string } | null {
  // A trailing exclusion ("..., moongfali nahi") is read separately as a restriction, never as the dish.
  const verbs = "dikhao|dikhaiye|batao|chahiye|mangwa do|mangwao|mangao|order karo|order kar do";
  const phrase = normalize(text).replace(new RegExp(" (" + verbs + ") (?:aur |lekin |par |but )?(?:[a-z]+ ){1,3}(?:nahi|ke bina|mat dalna|mat daalna)$"), " $1");
  const match = new RegExp("^(?:(?:mujhe|humein|hume) )?(?:" + N + " )?(.+?) (" + verbs + ")$").exec(phrase);
  if (!match || mealWords.test(match[2])) return null;
  const words = match[2].split(" ");
  if (!words.every((word) => /^[a-z]{2,}$/.test(word) && !notFood.has(word) && !(word in hindiCounts) && !(word in hindiOrdinals))) return null;
  return { order: /mangwa|mangao|order/.test(match[3]), quantity: match[1] ? count(match[1])! : 1, query: match[2] };
}

// ---- Replies: the same verified facts, rendered in Roman-script Hinglish ----------------------
const money = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const rupees = (amount: number) => "₹" + money.format(amount);
export const hiQuantity = (quantity: number, name: string) => quantity + " × " + name;
const hiJoin = (items: string[]) => items.length <= 1 ? items.join("") : items.slice(0, -1).join(", ") + " aur " + items.at(-1);

export const hi = {
  cartLine(cart: Cart) {
    if (!cart.items.length) return "Aapka cart khaali hai.";
    return "Aapke cart mein " + hiJoin(cart.items.map((line) => hiQuantity(line.quantity, line.name))) + " " + (cart.items.length === 1 && cart.items[0].quantity === 1 ? "hai" : "hain") + " (" + rupees(cart.total) + ").";
  },
  totalLine(cart: Cart) {
    if (!cart.items.length) return "Ab aapka cart khaali hai.";
    const units = cart.items.reduce((sum, line) => sum + line.quantity, 0);
    return cart.items.length === 1 ? "Ab total " + rupees(cart.total) + " hai." : "Cart mein ab " + units + " items hain, total " + rupees(cart.total) + ".";
  },
  added: (names: string[], restaurant: string) => "Maine " + restaurant + " se " + hiJoin(names) + " cart mein add kar diya.",
  set: (quantity: number, name: string) => "Ho gaya — ab " + hiQuantity(quantity, name) + " hain.",
  removed: (name: string) => "Maine " + name + " hata diya.",
  lastRemoved: (name: string) => name + " aakhri tha, isliye maine use hata diya.",
  already: (quantity: number, name: string) => "Aapke paas pehle se " + hiQuantity(quantity, name) + " hain.",
  which: (names: string[], remove = false) => "Kaunsi dish " + (remove ? "hataun" : "badlun") + " — " + names.join(" ya ") + "?",
  emptyCart: "Aapka cart khaali hai. Kya add karun?",
  negated: "Theek hai, maine quantity nahi badli.",
  askQuantity: "Kitni quantity chahiye? Jaise \"2 kar do\".",
  noList: "Abhi chunne ke liye koi list nahi hai. Kya khana chahenge?",
  outOfRange: (size: number) => "Current list mein sirf " + size + " option" + (size === 1 ? "" : "s") + " hain. Kaunsa chahiye?",
  unmatched: "Yeh current list se match nahi hua. Kaunsa option number chahiye?",
  start: "Kya khana chahenge? Dish, cuisine ya budget batana kaafi hai.",
  more: (from: number, to: number) => "Yeh rahe options " + from + " se " + to + ".",
  notAssent: "Confirm karne ke liye button dabaiye ya \"yes\" likhiye. Maine abhi kuch nahi badla.",
  conditionFailed: (quantity: number, name: string, total: number, limit: number) =>
    hiQuantity(quantity, name) + " ka total " + rupees(total) + " hoga. Aapki condition " + rupees(limit) + " tak ki thi, isliye maine kuch nahi badla.",
  conditionUnchecked: "Main yeh condition abhi check nahi kar paya, isliye kuch nahi badla. Cart ke + aur − buttons use kijiye, ya thodi der baad phir try kijiye.",
  conditionUnclear: "Is condition ko main pakka samajh nahi paya, isliye cart nahi badla. Seedha likhiye, jaise \"2 kar do agar ₹500 ke andar hai\".",
  allergyHint: "Matlab: moongfali, tree nuts (jaise kaju, badam), ya dono?",
  insteadOf: (food: string) => "Theek hai, " + food + " nahi. Iske badle kya chahiye?",
  options: (count: string, query: string | undefined, scope: string, without: string) =>
    "Yeh rahe " + count + (query ? " " + query + " ke liye" : "") + (scope ? ", jo " + scope + " fit karte hain" : "") + without + ".",
};
