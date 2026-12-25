import { describe, expect, it } from "vitest";
import { discoveryConstraints } from "../../src/ai/discovery-input";
import { actionClause, checkedCondition, contradictsNegation, englishCondition, hasCondition, incrementCue, mentionsCount, quantityNegation } from "../../src/ai/guards";
import { detectLocale, hindiCounts, hinglishCommand, hinglishFood } from "../../src/ai/hinglish";
import { refinement } from "../../src/ai/language";
import { minimizeForModel, nothingToInterpret } from "../../src/ai/minimize";
import { dishExclusions, mealOnly, namedMeal } from "../../src/ai/conversation";

// P07.7 deterministic layer: whole-message commands with exactly one interpretation, and the
// independent checks that keep negation, numbers and conditions intact in both languages.

const counts = Object.entries(hindiCounts).filter(([word]) => word !== "chah").slice(0, 8) as [string, number][];

describe("thread language", () => {
  it("Hinglish function words switch the thread; dish names alone never do", () => {
    for (const dish of ["aloo paratha", "paneer butter masala", "dal makhani", "chole bhature", "masala dosa"]) {
      expect(detectLocale(dish, "en"), dish).toBe("en");
      expect(detectLocale(dish, "hi-Latn"), dish).toBe("hi-Latn");
      expect(detectLocale(`${dish} dikhao`, "en"), dish).toBe("hi-Latn");
      expect(detectLocale(`mujhe ${dish} chahiye`, "en"), dish).toBe("hi-Latn");
    }
  });
  it("short follow-ups keep the established language and a clear switch changes it", () => {
    for (const short of ["second one", "2", "yes", "the 3rd", "ok"]) {
      expect(detectLocale(short, "hi-Latn"), short).toBe("hi-Latn");
      expect(detectLocale(short, "en"), short).toBe("en");
    }
    expect(detectLocale("Show me something milder", "hi-Latn")).toBe("en");
    expect(detectLocale("please reply in English", "hi-Latn")).toBe("en");
    expect(detectLocale("Hinglish mein bolo", "en")).toBe("hi-Latn");
    expect(detectLocale("Cart dikhao", "en")).toBe("hi-Latn");
  });
});

describe("Hinglish quantity commands", () => {
  it.each(counts)("%s: set, increment, negation and correction keep the number's scope", (word, n) => {
    for (const phrase of [`${word} kar do`, `${word} kardo`, `${word} karo please`, `isko ${word} kar do`]) {
      expect(hinglishCommand(phrase), phrase).toEqual({ kind: "edit", action: "set", quantity: n, ref: "" });
    }
    expect(hinglishCommand(`dosa ki quantity ${word} kar do`)).toEqual({ kind: "edit", action: "set", quantity: n, ref: "dosa" });
    for (const phrase of [`${word} aur add karo`, `${word} aur daal do`, `${word} aur`]) {
      expect(hinglishCommand(phrase), phrase).toEqual({ kind: "edit", action: "increment", quantity: n, ref: "" });
    }
    for (const phrase of [`${word} mat karna`, `${word} mat karo`, `${word} nahi karna`]) expect(hinglishCommand(phrase), phrase).toEqual({ kind: "negated" });
    const [other, m] = counts.find(([, value]) => value !== n)!;
    expect(hinglishCommand(`${word} nahi, ${other} kar do`)).toEqual({ kind: "edit", action: "set", quantity: m, ref: "", correction: true });
    expect(hinglishCommand(`${word} nahi, ${word} kar do`)).toEqual({ kind: "ask_quantity" });
  });

  it("a condition is kept whole with the exact whole-rupee bound", () => {
    for (const [word, n] of counts.slice(1, 4)) {
      for (const amount of [299, 500, 1250]) {
        expect(hinglishCommand(`${word} kar do agar ${amount} ke andar hai`)).toMatchObject({ kind: "edit", action: "set", quantity: n, condition: { max_total: amount } });
        expect(hinglishCommand(`${word} kar do agar total ₹${amount} se kam ho`)).toMatchObject({ condition: { max_total: amount - 1 } });
        expect(hinglishCommand(`agar ₹${amount} tak ho to ${word} kar do`)).toMatchObject({ quantity: n, condition: { max_total: amount } });
        expect(hinglishCommand(`${word} aur add karo agar ${amount} tak rahe`)).toMatchObject({ action: "increment", condition: { max_total: amount } });
      }
    }
    for (const phrase of ["do kar do agar sasta ho", "do kar do jab tak 500 ke andar ho", "agar achha hai to do kar do", "do kar do warna rehne do"]) {
      expect(hinglishCommand(phrase), phrase).toEqual({ kind: "unparsed_condition" });
    }
  });

  it("assent before 'lekin' is never approval: the rest is interpreted on its own", () => {
    for (const lead of ["Haan, lekin", "haan par", "ji lekin", "theek hai lekin"]) {
      expect(hinglishCommand(`${lead} quantity badal do`)).toEqual({ kind: "ask_quantity" });
      expect(hinglishCommand(`${lead} teen kar do`)).toEqual({ kind: "edit", action: "set", quantity: 3, ref: "" });
    }
  });

  it("cart reads and named foods need no model; anything else returns null", () => {
    for (const phrase of ["Cart dikhao", "mera cart dikhao", "cart mein kya hai", "basket dikha do"]) expect(hinglishCommand(phrase), phrase).toEqual({ kind: "view_cart" });
    expect(hinglishFood("masala dosa dikhao")).toEqual({ order: false, quantity: 1, query: "masala dosa" });
    expect(hinglishFood("do idli mangwa do")).toEqual({ order: true, quantity: 2, query: "idli" });
    for (const phrase of ["kuch teekha dikhao", "cart dikhao", "nashta dikhao", "dosa nahi dikhao", "menu dikhao"]) expect(hinglishFood(phrase), phrase).toBeNull();
    for (const phrase of ["aaj kya khaun", "kuch naya batao", "paneer"]) expect(hinglishCommand(phrase), phrase).toBeNull();
  });
});

describe("English conditions", () => {
  const edits = [["make it two", "set", 2], ["add one more", "increment", 1], ["double it", "double", 1], ["make it 3", "set", 3]] as const;
  const bounds = [["under", -1], ["below", -1], ["less than", -1], ["within", 0], ["up to", 0], ["at most", 0]] as const;
  it("reads the edit and a one-off maximum, in either order", () => {
    for (const [edit, action, quantity] of edits) {
      for (const [bound, offset] of bounds) {
        for (const amount of [300, 544]) {
          for (const phrase of [`${edit} if the total stays ${bound} ₹${amount}`, `${edit} only if it's ${bound} ${amount}`, `If it's ${bound} ${amount}, ${edit}`]) {
            expect(englishCondition(phrase), phrase).toMatchObject({ edit: { action, quantity }, condition: { max_total: amount + offset } });
          }
        }
      }
    }
  });
  it("never guesses a condition it cannot read", () => {
    for (const phrase of ["make it two unless it's expensive", "make it two if it tastes good", "add one more as long as it is cheap"]) {
      expect(englishCondition(phrase), phrase).toBe("unparsed");
    }
    expect(englishCondition("make it two")).toBeNull();
    expect(hasCondition("order dosa if available")).toBe(false);
    expect(hasCondition("make it two if under 500")).toBe(true);
  });
  it("negation scoping a quantity or action is detected; preference negation is not", () => {
    for (const phrase of ["don't make it two", "not two, three", "do mat karna", "do nahi, teen", "never add that"]) expect(quantityNegation(phrase), phrase).toBe(true);
    for (const phrase of ["order dosa, not spicy", "add paneer, no peanuts", "make it two"]) expect(quantityNegation(phrase), phrase).toBe(false);
    expect(contradictsNegation("no dosa today, something else", "dosa")).toBe(true);
    expect(contradictsNegation("aaj dosa nahi kuch naya", "dosas")).toBe(true);
    expect(contradictsNegation("dosa please, no peanuts", "dosa")).toBe(false);
  });
});

describe("restrictions, meals and exclusions in Hinglish", () => {
  it("whole-rupee bounds: 'se kam' is one rupee under, 'tak' and 'ke andar' include the amount", () => {
    for (const amount of [150, 300, 1200]) {
      expect(discoveryConstraints(`₹${amount} se kam mein kuch dikhao`).hard.max_total).toBe(amount - 1);
      expect(discoveryConstraints(`₹${amount} tak`).hard.max_total).toBe(amount);
      expect(discoveryConstraints(`${amount} ke andar dosa`).hard.max_total).toBe(amount);
    }
    expect(discoveryConstraints("30 min ke andar").hard).toEqual({ max_eta: 30 });
  });
  it("allergens: exclusion words map exactly, and 'nuts' asks which", () => {
    expect(discoveryConstraints("Bina moongfali").hard.avoid).toEqual(["peanut"]);
    expect(discoveryConstraints("moongfali nahi chahiye").hard.avoid).toEqual(["peanut"]);
    expect(discoveryConstraints("kaju nahi").hard.avoid).toEqual(["tree_nut"]);
    for (const phrase of ["Nuts se allergy hai", "nuts nahi", "bina nuts"]) {
      const parsed = discoveryConstraints(phrase);
      expect(parsed.clarify, phrase).toBe("Do you avoid peanuts, tree nuts, or both?");
      expect(parsed.hard.avoid, phrase).toBeUndefined();
    }
    // A dish negated in Hinglish is not an allergy question.
    expect(discoveryConstraints("aaj dosa nahi").clarify).toBeUndefined();
    expect(discoveryConstraints("kuch teekha dikhao").hard.min_spice).toBe(4);
    expect(discoveryConstraints("kam teekha dikhao").hard.min_spice).toBeUndefined();
  });
  it("named meals and request-only exclusions", () => {
    expect(namedMeal("Nashta dikhao")).toBe("breakfast");
    expect(namedMeal("shaam ka nashta")).toBe("snack");
    expect(namedMeal("raat ka khana batao")).toBe("dinner");
    expect(mealOnly("Nashta dikhao")).toBe(true);
    expect(mealOnly("nashta mein dosa dikhao")).toBe(false);
    expect(dishExclusions("Aaj dosa nahi, kuch naya")).toMatchObject({ exclude: ["dosa"] });
    expect(dishExclusions("bina biryani kuch dikhao").exclude).toEqual(["biryani"]);
    expect(dishExclusions("do nahi teen kar do").exclude).toEqual([]);
  });
  it("relative refinements", () => {
    expect(refinement("thoda kam teekha dikhao")).toEqual({ kind: "less_spicy" });
    expect(refinement("zyada teekha wala")).toEqual({ kind: "spicier" });
    expect(refinement("sasta wala dikhao")).toEqual({ kind: "cheaper" });
    expect(refinement("isi jaisa kuch")).toEqual({ kind: "similar" });
    expect(refinement("ek kam karo")).toBeNull();
  });
});

describe("model-bound minimization", () => {
  it("replaces identity, contact and health spans with neutral placeholders", () => {
    const cases: [string, string[], string[]][] = [
      ["My name is Asha Rao, show dosa", ["[name]", "dosa"], ["Asha", "Rao"]],
      ["call me on 9876543210 for paneer", ["[phone]", "paneer"], ["9876543210"]],
      ["I'm allergic to peanuts and shellfish, show biryani", ["[restriction]", "biryani"], ["peanuts", "shellfish"]],
      ["Nuts se allergy hai, kuch teekha dikhao", ["[restriction]", "teekha"], ["Nuts se allergy"]],
      ["I am diabetic, something light", ["[health]", "light"], ["diabetic"]],
      ["pincode 560001 pe dosa", ["[address]", "dosa"], ["560001"]],
    ];
    for (const [input, kept, removed] of cases) {
      const output = minimizeForModel(input);
      for (const part of kept) expect(output, input).toContain(part);
      for (const part of removed) expect(output, input).not.toContain(part);
    }
    // Prices, quantities and dish words are not personal data.
    expect(minimizeForModel("do kar do agar ₹1,250 ke andar hai")).toBe("do kar do agar ₹1,250 ke andar hai");
    expect(nothingToInterpret(minimizeForModel("my name is Asha"))).toBe(true);
    expect(nothingToInterpret(minimizeForModel("Show dosa"))).toBe(false);
  });
});

describe("independent checks of a model-read condition", () => {
  const strictWords = ["stays under", "is below", "less than", "se kam ho", "ke neeche rahe"];
  const inclusiveWords = ["is within", "doesn't go over", "up to", "tak rahe", "cross na ho", "ke andar ho", "stays at or below", "comes to that or less", "is at most"];
  const amounts = [99, 272, 500, 1_250, 2_000];
  it("uses the stated amount, strict for below-style wording, never above what was said", () => {
    for (const amount of amounts) {
      for (const word of strictWords) {
        const text = `make it two if the total ${word} ₹${amount.toLocaleString("en-IN")}`;
        for (const proposed of [amount, amount - 1]) expect(checkedCondition(text, { max_total: proposed }), text).toEqual({ max_total: amount - 1 });
      }
      for (const word of inclusiveWords) {
        const text = `do kar do agar total ${amount} ${word}`;
        expect(checkedCondition(text, { max_total: amount }), text).toEqual({ max_total: amount });
        // A stricter model reading is kept: the result is the smaller of the two.
        expect(checkedCondition(text, { max_total: amount - 1 }), text).toEqual({ max_total: amount - 1 });
      }
    }
  });
  it("refuses limits the customer never wrote, other filters, and inverted conditions", () => {
    for (const amount of amounts) {
      const text = `make it two as long as the bill is within ${amount}`;
      expect(checkedCondition(text, { max_total: amount + 50 })).toBeNull();
      expect(checkedCondition(text, { max_total: amount * 10 })).toBeNull();
      expect(checkedCondition(text, { max_total: amount, max_eta: 30 })).toBeNull();
      expect(checkedCondition(text, {})).toBeNull();
      expect(checkedCondition(`make it two unless the total is over ${amount}`, { max_total: amount })).toBeNull();
      expect(checkedCondition(`teen kar do warna ${amount} se zyada ho jayega`, { max_total: amount })).toBeNull();
    }
  });
  it("finds a stated quantity in digits, English or Hindi words, and tells increments from absolute quantities", () => {
    const words: [string, number][] = [["2", 2], ["two", 2], ["do", 2], ["teen", 3], ["three", 3], ["chaar", 4], ["5", 5]];
    for (const [word, value] of words) {
      expect(mentionsCount(`please make it ${word} if under 500`, value), word).toBe(true);
      expect(mentionsCount(`please make it ${word} if under 500`, value + 1), word).toBe(false);
    }
    for (const text of ["one more if the total stays under 500", "ek aur daal do agar 500 ke andar ho", "add another if within 400"]) expect(incrementCue(text), text).toBe(true);
    for (const text of ["make it two if the total stays under 500", "teen kar do agar 500 tak ho"]) expect(incrementCue(text), text).toBe(false);
  });
});

it("reads negation only in the action part of a conditional sentence", () => {
  for (const [text, action] of [
    ["make it two as long as I don't pay more than 500", "make it two "],
    ["don't add it if the total goes over 500", "don't add it "],
    ["if it doesn't go over 500, then make it two", "make it two"],
    ["agar total 500 se upar na jaye to teen kar do", "teen kar do"],
    ["one more please, but only if it stays under 400", "one more please, but "],
  ] as const) {
    expect(actionClause(text), text).toBe(action);
    expect(quantityNegation(actionClause(text)), text).toBe(/don't/.test(action));
  }
});

it("reads 'halka' as light, not milder, and a negated 'zyada teekha' as milder", () => {
  for (const text of ["kuch halka sa chahiye", "halka khana dikhao", "raat ke liye halki si cheez"]) expect(refinement(text), text).toBeNull();
  for (const text of ["zyada teekha nahi", "bahut teekha mat", "halka teekha chalega", "kam teekha wala"]) expect(refinement(text), text).toEqual({ kind: "less_spicy" });
  for (const text of ["zyada teekha chahiye", "aur teekha"]) expect(refinement(text), text).toEqual({ kind: "spicier" });
});

it("never turns a negated spice wish into a spicy filter, in either language", () => {
  for (const text of ["something light that isn't too spicy", "not too spicy please", "nothing spicy for dinner", "aren't very spicy ones",
    "zyada teekha nahi chahiye", "bahut teekha mat dena", "teekha nahi", "halka teekha chalega"]) {
    expect(discoveryConstraints(text).hard.min_spice, text).toBeUndefined();
  }
  for (const text of ["something spicy", "teekha wala dikhao", "masaledar chahiye"]) expect(discoveryConstraints(text).hard.min_spice, text).toBe(4);
});

it("P07.9: a trailing exclusion keeps the order and quantity, and is read as a restriction", () => {
  expect(hinglishFood("Do dosa mangwa do, moongfali nahi")).toEqual({ order: true, quantity: 2, query: "dosa" });
  expect(discoveryConstraints("Do dosa mangwa do, moongphali nahi").hard.avoid).toContain("peanut");
  expect(hinglishFood("masala dosa dikhao, paneer ke bina")).toEqual({ order: false, quantity: 1, query: "masala dosa" });
  expect(hinglishFood("dosa nahi chahiye")).toBeNull();
  expect(hinglishFood("paneer nahi")).toBeNull();
});
