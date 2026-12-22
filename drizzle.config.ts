import { loadEnvConfig } from "@next/env";
import { defineConfig } from "drizzle-kit";

loadEnvConfig(process.cwd(), true);
const url = process.env.DIRECT_DATABASE_URL;
const parsed = url ? URL.parse(url) : null;

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  ...(url && parsed && parsed.hostname.toLowerCase() !== "direct_host" ? { dbCredentials: { url } } : {}),
});
