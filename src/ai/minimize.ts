// Model-bound text minimization (P07.7). Gemini's unpaid terms forbid sending sensitive,
// confidential or personal information, and the same minimized text goes to the fallback.
// Restrictions in a message are parsed and kept by the controller before any model call, so
// replacing their wording with a neutral placeholder loses nothing the model is allowed to act on.
// Input has already passed safeUserText (address, credentials, email and links redacted).

const rules: [RegExp, string][] = [
  // Identity.
  [/\b(?:my name is|i am called|mera naam)\s+[\p{L}.'-]+(?:\s+[\p{L}.'-]+)?(?:\s+hai)?/giu, "[name]"],
  // Phone numbers: Indian mobiles and international formats (prices never reach ten digits).
  [/(?<![\d₹])(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g, "[phone]"],
  [/\+\d{1,3}[\s-]?\d{3,5}[\s-]?\d{3,8}\b/g, "[phone]"],
  [/\b(?:pin ?code|pin|zip)\s*:?\s*\d{6}\b/gi, "[address]"],
  // Health conditions and allergy statements: the controller already holds the parsed exclusions.
  [/\b(?:i(?:'m| am)?\s+)?(?:severely\s+)?(?:allergic|intolerant)\s+to\s+[\p{L} ,]+?(?=[.!?;]|,\s*(?:show|find|give|get|please|i|we|kuch|so)\b|\s+(?:but|so|please|show|find|give|get|want|need|lekin|kuch|dikhao)\b|$)/giu, "[restriction]"],
  [/\b[\p{L}]+(?:\s+[\p{L}]+)?\s+(?:se|ki|ka)\s+(?:allergy|allergic|intolerance)(?:\s+(?:hai|h|he|hain))?/giu, "[restriction]"],
  [/\b(?:food\s+)?(?:allerg(?:y|ies)|intolerance)\b(?:\s+(?:hai|h|he|hain))?/giu, "[restriction]"],
  [/\b(?:diabet\w*|sugar patient|pregnan\w*|blood pressure|bp patient|cholesterol|heart (?:condition|patient|problem)|kidney\w*|celiac|coeliac|asthma\w*|medical condition|medication|medicines?|dawai|bimar\w*)\b/giu, "[health]"],
];

/** Text that may be sent to an external model, with sensitive spans replaced by placeholders. */
export function minimizeForModel(text: string): string {
  let value = text;
  for (const [pattern, placeholder] of rules) value = value.replace(pattern, placeholder);
  return value.replace(/(\[(\w+)\])(?:[\s,]*\[\2\])+/g, "$1").replace(/\s{2,}/g, " ").trim();
}

/** True when nothing meaningful remains for a model to interpret after minimization. */
export function nothingToInterpret(minimized: string) {
  return !/\p{L}{2,}/u.test(minimized.replace(/\[\w+\]/g, " "));
}
