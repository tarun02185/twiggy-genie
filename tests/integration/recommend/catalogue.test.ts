import { describe, expect, it } from "vitest";
import { dishProfile, dishTable } from "../../../src/commerce/dish-map";
import { createDatabase } from "../../../src/db/client";
import { dishes, restaurants } from "../../../src/db/schema";
import { eq } from "drizzle-orm";
import { testDatabaseUrl } from "../database";

// R10 over the seeded catalogue: every offer maps to exactly one reference row,
// and desserts appear only where the data puts them.
describe.skipIf(!testDatabaseUrl)("P07.6 catalogue mapping (R10)", () => {
  it("maps all seeded offers to the 46 reference bases", async ({ skip }) => {
    const { pool, db } = createDatabase(testDatabaseUrl!);
    const rows = await db.select({ id: dishes.id, name: dishes.name, cuisine: restaurants.cuisine })
      .from(dishes).innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId)).finally(() => pool.end());
    if (rows.length === 0) {
      console.warn("Empty test catalogue. Seed-dependent cart, conversation and recommendation checks are skipped. Run the seeded local suites for catalogue acceptance.");
      skip("The private challenge catalogue is absent.");
    }
    expect(rows).toHaveLength(3_000);
    const used = new Map<string, number>();
    for (const row of rows) {
      const profile = dishProfile(row.name);
      expect(profile.mapped, row.id + " " + row.name).toBe(true);
      expect(dishTable.filter((entry) => entry.base === profile.base)).toHaveLength(1);
      used.set(profile.base, (used.get(profile.base) ?? 0) + 1);
      if (profile.dessert) expect(row.cuisine).toBe("Desserts");
    }
    expect(dishTable).toHaveLength(46);
    expect(used.size).toBe(46);
  });
});
