import { headers } from "next/headers";
import { configuredDatabaseUrl, getDatabase } from "../db/client";
import { readProfile } from "../db/repositories/profiles";
import { readBrowserPrincipal } from "./auth";

export async function readBrowserAccount() {
  if (!configuredDatabaseUrl(process.env.DATABASE_URL)) return null;
  try {
    const principal = await readBrowserPrincipal(new Headers(await headers()));
    if (!principal) return null;
    return { profile: await readProfile(getDatabase(), principal), principal };
  } catch {
    throw new Error("The account service is temporarily unavailable.");
  }
}
