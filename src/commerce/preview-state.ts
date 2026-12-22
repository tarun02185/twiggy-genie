import { and, eq, type SQL } from "drizzle-orm";
import { previews } from "../db/schema";
import type { Transaction } from "./catalogue";

export const closedPreview = { encryptedToken: null, stageDigest: null, stageSession: null } as const;

export function invalidatePreviews(tx: Transaction, ownerId: string, scope?: SQL) {
  return tx.update(previews).set({ status: "stale", ...closedPreview }).where(and(
    eq(previews.ownerId, ownerId), eq(previews.status, "open"), scope,
  ));
}
