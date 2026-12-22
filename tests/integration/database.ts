import { configuredDatabaseUrl } from "../../src/db/client";

const configured = process.env.TEST_DATABASE_URL;

if (configured !== undefined) {
  const url = configuredDatabaseUrl(configured);
  if (!url || !/^\/[a-z][a-z0-9_]*_test$/i.test(new URL(url).pathname)) {
    throw new Error("TEST_DATABASE_URL must select a separate PostgreSQL database whose name ends in _test.");
  }
}

export const testDatabaseUrl = configured;
