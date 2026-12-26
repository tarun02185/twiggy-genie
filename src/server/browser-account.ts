import { headers } from "next/headers";
import { configuredDatabaseUrl, getDatabase } from "../db/client";
import { readProfile } from "../db/repositories/profiles";
import { readBrowserSession } from "./auth";

export async function readBrowserAccount() {
  if (!configuredDatabaseUrl(process.env.DATABASE_URL)) return null;
  try {
    const current = await readBrowserSession(new Headers(await headers()));
    if (!current) return null;
    const principal = { authUserId: current.user.id, sessionId: current.session.id };
    // The display name is only shown back to its owner (greeting and navigation).
    return { profile: await readProfile(getDatabase(), principal), principal, name: current.user.name?.trim() ?? "" };
  } catch {
    throw new Error("The account service is temporarily unavailable.");
  }
}
