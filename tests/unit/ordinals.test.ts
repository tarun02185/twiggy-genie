import { describe, expect, it } from "vitest";
import { hindiCounts, hindiOrdinals, hinglishCommand } from "../../src/ai/hinglish";
import { mentionedPositions, resolveIn, type Referable } from "../../src/ai/references";
import { editIntent } from "../../src/ai/turn-intent";

// Ordinal interpretation recorded in the final P07.6 verification (4c73b19), for English and
// Hinglish. Phrasings are generated from number tables and templates over synthetic lists, so the
// rules are checked for every position rather than for a few remembered sentences or dishes.

const englishOrdinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
  "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth"];
const suffix = (n: number) => n + (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th");
const cardinals = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const hindiOrdinal = (n: number) => Object.entries(hindiOrdinals).filter(([, value]) => value === n).map(([word]) => word);
const hindiCount = (n: number) => Object.entries(hindiCounts).filter(([, value]) => value === n).map(([word]) => word);

function list(size: number, seed: number): Referable[] {
  return Array.from({ length: size }, (_, index) => ({
    id: "D" + String(9000 + seed * 100 + index).padStart(4, "0"),
    name: "Synthetic " + String.fromCharCode(65 + ((index * 7 + seed) % 26)) + (index + seed),
    price: 100 + ((index * 37 + seed) % 400), spice: (index + seed) % 6,
  }));
}

// Several list shapes: one page, a page plus a revealed batch of ten, and a short final batch.
const shapes = [{ size: 10, batchStart: 1 }, { size: 20, batchStart: 11 }, { size: 25, batchStart: 21 }, { size: 14, batchStart: 11 }];

const stableEnglish = (n: number) => [
  `add the ${englishOrdinals[n - 1]} one`, `the ${suffix(n)}`, `${englishOrdinals[n - 1]} option`, `option ${n}`, `number ${n}`, `#${n}`,
  ...(n <= 10 ? [`option ${cardinals[n - 1]}`] : []),
];
const stableHinglish = (n: number) => [
  ...hindiOrdinal(n).map((word) => `${word} wala`), ...hindiCount(n).flatMap((word) => [`${word} number wala`, `number ${word}`]),
  `${n} number wala`,
];
const batchEnglish = (n: number) => [
  `the ${englishOrdinals[n - 1]} of the new ones`, `the ${suffix(n)} one in the latest batch`, `${englishOrdinals[n - 1]} of the newest options`,
  `the ${englishOrdinals[n - 1]} one from the new list`, `the ${suffix(n)} of the recent ones`,
];
const batchHinglish = (n: number) => hindiOrdinal(n).flatMap((word) => [`naye wale mein se ${word}`, `nayi list ka ${word}`]);

describe("stable displayed numbering", () => {
  for (const [index, shape] of shapes.entries()) {
    const items = list(shape.size, index);
    it(`plain positions keep their displayed number (${shape.size} shown, latest batch from ${shape.batchStart})`, () => {
      for (let n = 1; n <= Math.min(shape.size, 10); n++) {
        for (const phrase of [...stableEnglish(n), ...stableHinglish(n)]) {
          expect(resolveIn(phrase, items, { batchStart: shape.batchStart }), phrase).toEqual({ kind: "found", ids: [items[n - 1].id] });
        }
      }
    });
    it(`explicit references to the newest batch count from its first option (${shape.size}/${shape.batchStart})`, () => {
      const batch = shape.size - shape.batchStart + 1;
      for (let n = 1; n <= Math.min(batch, 10); n++) {
        for (const phrase of [...batchEnglish(n), ...batchHinglish(n)]) {
          expect(resolveIn(phrase, items, { batchStart: shape.batchStart }), phrase).toEqual({ kind: "found", ids: [items[shape.batchStart + n - 2].id] });
        }
      }
    });
    it(`"last" is the last option shown (${shape.size})`, () => {
      for (const phrase of ["the last one", "aakhri wala", "the last of the new ones"]) {
        expect(resolveIn(phrase, items, { batchStart: shape.batchStart }), phrase).toEqual({ kind: "found", ids: [items.at(-1)!.id] });
      }
    });
    it(`"latest" resolves only when one reading exists, otherwise lists each reading once (${shape.size}/${shape.batchStart})`, () => {
      const focus = items[2].id;
      for (const phrase of ["add the latest one", "the newest one", "the most recent one"]) {
        const plain = resolveIn(phrase, items, { batchStart: shape.batchStart });
        // After a revealed batch, the last option and the first new option are both readings.
        expect(plain, phrase).toEqual(shape.batchStart > 1
          ? { kind: "ambiguous", latest: true, ids: [items.at(-1)!.id, items[shape.batchStart - 1].id] }
          : { kind: "found", ids: [items.at(-1)!.id] });
        // A dish touched last is another reading, never silently preferred.
        const touched = resolveIn(phrase, items, { batchStart: shape.batchStart, focus });
        expect(touched.kind, phrase).toBe("ambiguous");
        expect((touched as { ids: string[] }).ids).toEqual([...new Set([items.at(-1)!.id, ...(shape.batchStart > 1 ? [items[shape.batchStart - 1].id] : []), focus])]);
        // A focus that is itself the last option adds no new reading.
        expect(resolveIn(phrase, items, { focus: items.at(-1)!.id })).toEqual({ kind: "found", ids: [items.at(-1)!.id] });
      }
    });
    it(`positions beyond the list are reported, never clamped (${shape.size})`, () => {
      expect(resolveIn(`option ${shape.size + 1}`, items)).toEqual({ kind: "out_of_range", position: shape.size + 1, size: shape.size });
      const batch = shape.size - shape.batchStart + 1;
      expect(resolveIn(`the ${suffix(batch + 1)} of the new ones`, items, { batchStart: shape.batchStart }).kind).toBe("out_of_range");
    });
  }

  it("without a revealed batch, a 'new ones' qualifier is the same displayed number", () => {
    const items = list(8, 9);
    for (let n = 1; n <= 8; n++) expect(resolveIn(batchEnglish(n)[0], items)).toEqual({ kind: "found", ids: [items[n - 1].id] });
  });
});

describe("quantities are never read as positions", () => {
  it.each(cardinals.slice(1, 6).map((word, index) => [word, index + 2] as const))("%s", (word, n) => {
    for (const phrase of [`make it ${word}`, `add ${word} more`, `${n} more`, `${word} servings`]) expect(mentionedPositions(phrase), phrase).toEqual([]);
    for (const hindi of hindiCount(n)) {
      for (const phrase of [`${hindi} kar do`, `${hindi} aur add karo`, `${hindi} mat karna`]) {
        expect(mentionedPositions(phrase), phrase).toEqual([]);
        const command = hinglishCommand(phrase);
        expect(command?.kind === "add", phrase).toBe(false);
      }
    }
  });

  it("'N number wala' adds one unit of option N, never N units", () => {
    for (let n = 1; n <= 10; n++) {
      for (const phrase of [...hindiCount(n).map((word) => `${word} number wala add karo`), `${n} number wala add kar do`, `number ${hindiCount(n)[0]} chahiye`]) {
        const command = hinglishCommand(phrase);
        expect(command, phrase).toMatchObject({ kind: "add", quantity: 1 });
        expect(mentionedPositions((command as { ref: string }).ref), phrase).toEqual([n]);
      }
    }
  });
});

describe("text commands that point at a position", () => {
  it("batch and latest references become add commands instead of dish-name searches", () => {
    for (let n = 1; n <= 5; n++) {
      for (const phrase of [batchEnglish(n)[0], batchEnglish(n)[3], `add ${batchEnglish(n)[1]}`]) {
        expect(editIntent(phrase), phrase).toMatchObject({ action: "add", quantity: 1 });
      }
    }
    for (const phrase of ["add the latest one", "the latest one", "the newest one"]) expect(editIntent(phrase), phrase).toMatchObject({ action: "add" });
  });

  it("menu phrasing names a position the resolver can read", () => {
    const items = list(10, 3);
    for (let n = 1; n <= 10; n++) {
      for (const phrase of [`view the menu of the ${englishOrdinals[n - 1]} one`, `open the menu for option ${n}`, ...hindiOrdinal(n).slice(0, 1).map((word) => `${word} wale ka menu dikhao`)]) {
        expect(resolveIn(phrase, items), phrase).toEqual({ kind: "found", ids: [items[n - 1].id] });
      }
    }
  });
});
