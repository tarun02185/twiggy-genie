import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export function configuredDatabaseUrl(value: string | undefined): string | undefined {
  const url = value ? URL.parse(value) : null;
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol)) return undefined;
  if (!url.username || url.pathname.length < 2 || /^(pool_host|direct_host)$/i.test(url.hostname)) return undefined;

  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const sslMode = url.searchParams.get("sslmode");
  if (!local && sslMode !== "require" && sslMode !== "verify-full") return undefined;
  return value;
}

export function createDatabase(connectionString: string) {
  const pool = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 10_000 });
  pool.on("error", () => console.error("PostgreSQL idle connection failed."));
  return { pool, db: drizzle(pool, { schema }) };
}

export type Database = ReturnType<typeof createDatabase>["db"];

let runtimeDatabase: Database | undefined;

export function getDatabase(): Database {
  if (runtimeDatabase) return runtimeDatabase;
  const url = configuredDatabaseUrl(process.env.DATABASE_URL);
  if (!url) throw new Error("Configure DATABASE_URL with a PostgreSQL connection.");
  runtimeDatabase = createDatabase(url).db;
  return runtimeDatabase;
}
