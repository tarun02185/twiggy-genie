import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import sharp from "sharp";
import { expect, it } from "vitest";
import { loadCatalogue } from "../../scripts/catalogue/input";
import { canonicalBase, dishTable } from "../../src/commerce/dish-map";
import { dishArt, dishTone, displayDish } from "../../src/lib/dish-art";

const directory = process.env.DATA_DIR ?? "data/twiggy_genie_v1";

it("keeps both coastal and size labels visible and distinguishes the two dosas", () => {
  expect(displayDish("Veg Thali (Coastal) (Combo)")).toEqual({ base: "Veg Thali (Coastal)", variant: "Combo" });
  expect(dishArt("  VEG   Thali (Coastal) (large) ")).toEqual(dishArt("Veg Thali"));
  expect(dishArt("Masala Dosa (Special)")?.slug).toBe("masala-dosa");
  expect(dishArt("Mysore Masala Dosa (Regular)")?.slug).toBe("mysore-masala-dosa");
  for (const name of ["", "constructor", "Future Dosa", "Masala Dosa (New)", "Fish Fry (Coastal)"]) {
    expect(dishArt(name)).toBeNull();
  }
  expect(dishTone("Future Dosa")).toBe(dishTone("Future Dosa (Combo)"));
});

it("has a distinct transparent WebP pair for every canonical base", async () => {
  const hashes = new Set<string>();
  let bytes = 0;
  let largest = { file: "", bytes: 0 };
  expect(dishTable).toHaveLength(46);
  for (const { base, label } of dishTable) {
    const slug = base.replaceAll(" ", "-");
    expect(dishArt(label)?.slug, label).toBe(slug);
    const samples = [];
    for (const suffix of ["", "-sm"]) {
      const file = `${slug}${suffix}.webp`;
      const data = readFileSync(`public/art/${file}`);
      bytes += data.length;
      if (data.length > largest.bytes) largest = { file, bytes: data.length };
      const hash = createHash("sha256").update(data).digest("hex");
      expect(hashes.has(hash), file).toBe(false);
      hashes.add(hash);
      const image = sharp(data);
      const meta = await image.metadata();
      expect(meta, file).toMatchObject({ format: "webp", hasAlpha: true });
      if (suffix) expect(meta.width).toBe(176);
      else expect(meta.width).toBeGreaterThan(300);
      samples.push(await image.flatten({ background: "#fcf9f3" }).resize(24, 24, { fit: "fill" }).raw().toBuffer());
    }
    // Compare decoded miniatures so a switched thumbnail fails even when both files exist.
    const [hero, thumb] = samples;
    const difference = hero.reduce((sum, value, i) => sum + Math.abs(value - thumb[i]), 0);
    expect(difference / hero.length, slug).toBeLessThan(8);
  }
  console.info({ bases: dishTable.length, files: hashes.size, bytes, largest });
});

it.skipIf(!process.env.DATA_DIR && !existsSync(directory))("maps every v1 seed offer to its canonical artwork", async () => {
  const { dishes } = await loadCatalogue(directory);
  const bases = new Set(dishes.map(({ name }) => canonicalBase(name)));
  const mismatches = dishes.filter(({ name }) => dishArt(name)?.slug !== canonicalBase(name).replaceAll(" ", "-"));
  console.info({ bases: bases.size, offers: dishes.length, mismatches: mismatches.length });
  expect(dishes).toHaveLength(3_000);
  expect(bases).toEqual(new Set(dishTable.map(({ base }) => base)));
  expect(mismatches.map(({ id }) => id)).toEqual([]);
});
