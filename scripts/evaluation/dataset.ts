import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { allergenSchema, citySchema, dietSchema } from "../../src/contracts/identity";
import { loadCatalogue } from "../catalogue/input";
import { Oracle } from "./oracle";

// Official cases are read exactly as supplied. The profile object is forwarded byte-for-byte
// semantically: no default budget is added and no field is normalized.
export const officialCase = z.strictObject({
  id: z.number().int().min(1).max(40),
  profile: z.strictObject({
    diet: dietSchema, allergens: z.array(allergenSchema), city: citySchema, budget: z.number().int().nonnegative().optional(),
  }),
  text: z.string().min(1),
  expect: z.record(z.string(), z.union([z.boolean(), z.string(), z.number()])),
});
export type OfficialCase = z.output<typeof officialCase>;

export type Dataset = {
  directory: string;
  cases: OfficialCase[];
  oracle: Oracle;
  /** SHA-256 of intents.json, restaurants.json and dishes.json, in that order, joined by ":". */
  checksum: string;
  intentsSha256: string;
};

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export async function loadDataset(directory = process.env.DATA_DIR ?? "data/twiggy_genie_v1"): Promise<Dataset> {
  const dir = resolve(directory);
  // loadCatalogue verifies the organizer manifest checksums and JSON/CSV parity.
  const catalogue = await loadCatalogue(dir);
  const [intents, restaurants, dishes] = await Promise.all(["intents.json", "restaurants.json", "dishes.json"].map((f) => readFile(resolve(dir, f))));
  const cases = z.array(officialCase).length(40).parse(JSON.parse(intents.toString("utf8")));
  if (new Set(cases.map((c) => c.id)).size !== 40) throw new Error("Official case IDs must be unique.");
  return {
    directory: dir, cases, oracle: new Oracle(catalogue),
    checksum: [intents, restaurants, dishes].map(sha).join(":"), intentsSha256: sha(intents),
  };
}

/** Parses "1-5,9,12-14" into sorted unique official IDs. */
export function parseIds(spec: string | undefined): number[] {
  if (!spec || spec === "all") return Array.from({ length: 40 }, (_, i) => i + 1);
  const ids = new Set<number>();
  for (const part of spec.split(",").map((p) => p.trim()).filter(Boolean)) {
    const range = /^(\d+)-(\d+)$/.exec(part);
    const [from, to] = range ? [Number(range[1]), Number(range[2])] : [Number(part), Number(part)];
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > 40 || from > to) throw new Error("Invalid case selection: " + part);
    for (let id = from; id <= to; id++) ids.add(id);
  }
  return [...ids].sort((a, b) => a - b);
}
