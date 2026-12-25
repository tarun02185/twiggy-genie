// P07.9: what Listen reads aloud. One set of verified facts from a completed turn
// gives both the caption and the spoken text, with no translation model. Hinglish
// speech writes Hindi words in Devanagari so Bulbul pronounces them well.
// Never read: addresses, identity, tokens, raw tools, recommendation evidence or the full review.

import type { ChatResult } from "../contracts/chat";

export type SpeechLocale = "en" | "hi";
export type SpeechSummary = { display: string; speech: string; locale: SpeechLocale };

const units = ["शून्य", "एक", "दो", "तीन", "चार", "पाँच", "छह", "सात", "आठ", "नौ", "दस", "ग्यारह", "बारह", "तेरह", "चौदह", "पंद्रह",
  "सोलह", "सत्रह", "अठारह", "उन्नीस", "बीस", "इक्कीस", "बाईस", "तेईस", "चौबीस", "पच्चीस", "छब्बीस", "सत्ताईस", "अट्ठाईस", "उनतीस", "तीस",
  "इकतीस", "बत्तीस", "तैंतीस", "चौंतीस", "पैंतीस", "छत्तीस", "सैंतीस", "अड़तीस", "उनतालीस", "चालीस", "इकतालीस", "बयालीस", "तैंतालीस",
  "चवालीस", "पैंतालीस", "छियालीस", "सैंतालीस", "अड़तालीस", "उनचास", "पचास", "इक्यावन", "बावन", "तिरपन", "चौवन", "पचपन", "छप्पन",
  "सत्तावन", "अट्ठावन", "उनसठ", "साठ", "इकसठ", "बासठ", "तिरसठ", "चौंसठ", "पैंसठ", "छियासठ", "सड़सठ", "अड़सठ", "उनहत्तर", "सत्तर",
  "इकहत्तर", "बहत्तर", "तिहत्तर", "चौहत्तर", "पचहत्तर", "छिहत्तर", "सतहत्तर", "अठहत्तर", "उन्यासी", "अस्सी", "इक्यासी", "बयासी",
  "तिरासी", "चौरासी", "पचासी", "छियासी", "सत्तासी", "अट्ठासी", "नवासी", "नब्बे", "इक्यानवे", "बानवे", "तिरानवे", "चौरानवे", "पंचानवे",
  "छियानवे", "सत्तानवे", "अट्ठानवे", "निन्यानवे"];

/** A whole number in Hindi words, up to 99,99,999. */
export function hindiNumber(value: number): string {
  const n = Math.max(0, Math.round(value));
  if (n < 100) return units[n];
  const parts: string[] = [];
  const lakh = Math.floor(n / 100_000);
  const thousand = Math.floor((n % 100_000) / 1_000);
  const hundred = Math.floor((n % 1_000) / 100);
  const rest = n % 100;
  if (lakh) parts.push(hindiNumber(lakh) + " लाख");
  if (thousand) parts.push(units[thousand] + " हज़ार");
  if (hundred) parts.push(units[hundred] + " सौ");
  if (rest) parts.push(units[rest]);
  return parts.join(" ");
}

const inr = (value: number) => "₹" + Math.round(value).toLocaleString("en-IN");
const spokenInr = (value: number) => Math.round(value) + (Math.round(value) === 1 ? " rupee" : " rupees");
const ordinalsEn = ["First", "Second", "Third"];
const ordinalsHi = { display: ["Pehla", "Doosra", "Teesra"], speech: ["पहला", "दूसरा", "तीसरा"] };
const joinEn = (parts: string[]) => parts.length < 2 ? parts.join("") : parts.slice(0, -1).join(", ") + " and " + parts.at(-1);
const joinHi = (parts: string[], and: string) => parts.length < 2 ? parts.join("") : parts.slice(0, -1).join(", ") + " " + and + " " + parts.at(-1);
/** Names come from the catalogue; keep them short and free of markup. */
const clean = (name: string) => name.replace(/[<>{}[\]\\]/g, "").slice(0, 60);

/** The first sentence of an already displayed reply, when no structured facts apply. */
function leadSentence(text: string | null): string | null {
  if (!text) return null;
  const first = text.split(/(?<=[.?!])\s/)[0]?.trim().slice(0, 200) ?? "";
  // Never read anything that looks like a contact detail or a credential.
  if (!first || /@|\d{6,}|tg_|bearer|token/i.test(first)) return null;
  return first;
}

export function speechSummary(turn: { assistant_text: string | null; result: ChatResult | null }, locale: SpeechLocale): SpeechSummary | null {
  const result = turn.result;
  const hi = locale === "hi";
  const say = (display: string, speech: string = display): SpeechSummary => ({ display, speech, locale });

  if (result?.order) {
    const { status, total } = result.order;
    if (status === "CANCELLED") return hi ? say("Aapka order cancel ho gaya.", "आपका order cancel हो गया।") : say("Your order is cancelled.");
    return hi ? say(`Aapka order place ho gaya. Total ${inr(total)}.`, `आपका order place हो गया। कुल ${hindiNumber(total)} रुपये।`)
      : say(`Your order is placed. Total ${inr(total)}.`, `Your order is placed. Total ${spokenInr(total)}.`);
  }
  if (result?.review_id) {
    return hi ? say("Order review screen par hai. Total check karke button se approve kijiye.", "Order review screen पर है। Total check करके button से approve कीजिए।")
      : say("Your order review is on screen. Check the total and approve it with the button.");
  }
  if (result?.offers.length) {
    const top = result.offers.slice(0, 3);
    const count = result.list?.matching ?? result.offers.length;
    if (hi) {
      const shown = top.map((offer, i) => `${ordinalsHi.display[i]}: ${clean(offer.best.name)}, ${clean(offer.restaurant.name)} se, ${inr(offer.best.price)}`);
      const spoken = top.map((offer, i) => `${ordinalsHi.speech[i]}: ${clean(offer.best.name)}, ${clean(offer.restaurant.name)} से, ${hindiNumber(offer.best.price)} रुपये`);
      return say(`${count} options mile. ${shown.join(". ")}.`, `${hindiNumber(count)} options मिले। ${spoken.join("। ")}।`);
    }
    const shown = top.map((offer, i) => `${ordinalsEn[i]}, ${clean(offer.best.name)} from ${clean(offer.restaurant.name)} for ${inr(offer.best.price)}`);
    const spoken = top.map((offer, i) => `${ordinalsEn[i]}, ${clean(offer.best.name)} from ${clean(offer.restaurant.name)} for ${spokenInr(offer.best.price)}`);
    const lead = `I found ${count} ${count === 1 ? "option" : "options"}.`;
    return say(`${lead} ${shown.join(". ")}.`, `${lead} ${spoken.join(". ")}.`);
  }
  if (result?.cart) {
    const lines = result.cart.items.slice(0, 3);
    const more = result.cart.items.length - lines.length;
    if (!lines.length) return hi ? say("Aapka cart khaali hai.", "आपका cart खाली है।") : say("Your cart is empty.");
    if (hi) {
      const shown = lines.map((line) => `${line.quantity} ${clean(line.name)}`);
      const spoken = lines.map((line) => `${hindiNumber(line.quantity)} ${clean(line.name)}`);
      const extra = more ? [`${more} aur dish`] : [];
      const extraSpoken = more ? [`${hindiNumber(more)} और dish`] : [];
      return say(`Cart mein ${joinHi([...shown, ...extra], "aur")} hain. Total ${inr(result.cart.total)}.`,
        `Cart में ${joinHi([...spoken, ...extraSpoken], "और")} हैं। कुल ${hindiNumber(result.cart.total)} रुपये।`);
    }
    const shown = lines.map((line) => `${line.quantity} ${clean(line.name)}`);
    if (more) shown.push(`${more} more ${more === 1 ? "dish" : "dishes"}`);
    return say(`Your cart has ${joinEn(shown)}. Total ${inr(result.cart.total)}.`, `Your cart has ${joinEn(shown)}. Total ${spokenInr(result.cart.total)}.`);
  }
  if (result?.error && !turn.assistant_text) {
    return hi ? say("Screen par ek zaroori baat hai.", "Screen पर एक ज़रूरी बात है।") : say("There's an important message on screen.");
  }
  const lead = leadSentence(turn.assistant_text);
  return lead ? say(lead) : null;
}
