import { loadEnvConfig } from "@next/env";
import { configuredDatabaseUrl, createDatabase } from "../src/db/client";
import { loadCatalogue } from "./catalogue/input";
import { seedCatalogue } from "./catalogue/seed";

async function main() {
  loadEnvConfig(process.cwd(), true);
  const url = configuredDatabaseUrl(process.env.DIRECT_DATABASE_URL);
  if (!url) throw new Error("Configure DIRECT_DATABASE_URL before seeding.");
  const source = await loadCatalogue(process.env.DATA_DIR ?? "data/twiggy_genie_v1");
  const { db, pool } = createDatabase(url);
  try {
    const result = await seedCatalogue(db, source);
    console.log(JSON.stringify(result));
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error("Seed failed. Check the direct database connection, migrations, and the supplied dataset with npm run data:audit.");
  process.exitCode = 1;
});
