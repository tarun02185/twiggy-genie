import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadCatalogue } from "../../scripts/catalogue/input";

const dataDir = resolve(process.env.DATA_DIR ?? "data/twiggy_genie_v1");
const haveDataset = process.env.DATA_DIR !== undefined || existsSync(dataDir);
const manifest = {
  "restaurants.json": "4b5456c2fc5d90e8f641a93bf0ed376503597e3eab25f3b7b5b1142235eaed08",
  "dishes.json": "c83e1dea36bc499cc46e5b01205694a7c3315d16720ab6caea08b3ed15b15c23",
  "intents.json": "9135aee90a94cc974c912253203610d96d07e3c94f9afa4b1b42bd012df0a2bc",
};

function readFixture(file: keyof typeof manifest, expectedCount: number): unknown[] {
  const bytes = readFileSync(resolve(dataDir, file));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(manifest[file]);
  const rows: unknown = JSON.parse(bytes.toString("utf8"));
  expect(rows).toHaveLength(expectedCount);
  return rows as unknown[];
}

describe.skipIf(!haveDataset)("provided v1 fixtures", () => {
  it("validates both formats before accepting the catalogue", async () => {
    const parsed = await loadCatalogue(dataDir);
    expect(parsed.restaurants).toHaveLength(120);
    expect(parsed.dishes).toHaveLength(3_000);
    expect(parsed.intentCount).toBe(40);
  });

  it("matches the original files and record counts", () => {
    readFixture("restaurants.json", 120);
    readFixture("dishes.json", 3000);
    readFixture("intents.json", 40);
  });

  it("preserves closed restaurants, duplicate offers, and zero spice", () => {
    const restaurants = readFixture("restaurants.json", 120) as {
      id: string;
      is_open: boolean;
    }[];
    const dishes = readFixture("dishes.json", 3000) as {
      id: string;
      restaurant_id: string;
      name: string;
      spice_level: number;
    }[];

    expect(restaurants.filter((row) => !row.is_open).map((row) => row.id)).toEqual([
      "R013", "R026", "R039", "R052", "R065", "R078", "R091", "R104", "R117",
    ]);
    expect(new Set(dishes.map((row) => row.id)).size).toBe(3000);
    const offerNames = new Set(dishes.map((row) => JSON.stringify([row.restaurant_id, row.name])));
    expect(offerNames.size).toBeLessThan(dishes.length);
    expect(dishes.filter((row) => row.spice_level === 0)).toHaveLength(430);
  });
});
