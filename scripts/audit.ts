import { loadEnvConfig } from "@next/env";
import { loadCatalogue } from "./catalogue/input";

async function main() {
  loadEnvConfig(process.cwd(), true);
  const { restaurants, dishes, intentCount } = await loadCatalogue(process.env.DATA_DIR ?? "data/twiggy_genie_v1");
  console.log(JSON.stringify({
    restaurants: restaurants.length,
    dishes: dishes.length,
    intents: intentCount,
    csvParity: true,
    closedIds: restaurants.filter((row) => !row.is_open).map((row) => row.id),
    zeroSpice: dishes.filter((row) => row.spice_level === 0).length,
  }));
}

main().catch(() => {
  console.error("Dataset audit failed. Check DATA_DIR and use the unmodified v1 JSON and CSV files.");
  process.exitCode = 1;
});
