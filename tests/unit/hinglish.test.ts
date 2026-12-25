import { describe, expect, it } from "vitest";
import { discoveryConstraints } from "../../src/ai/discovery-input";
import { contradictsNegation, englishCondition, hasCondition, quantityNegation } from "../../src/ai/guards";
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
