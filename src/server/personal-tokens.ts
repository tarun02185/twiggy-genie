import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { invalidatePreviews } from "../commerce/preview-state";
import { credentials, previews, profiles } from "../db/schema";
import { ChatError, type getWebContext } from "./chat-context";
import { digestCredential, liveSession } from "./credentials";

type Identity = Awaited<ReturnType<typeof getWebContext>>;
const scope = (ownerId: string) => and(eq(credentials.ownerId, ownerId), eq(credentials.kind, "personal"));

export async function listPersonalTokens({ db, ownerId }: Identity) {
  return db.select({
    id: credentials.id, label: credentials.label, expires_at: credentials.expiresAt,
    revoked: sql<boolean>`${credentials.revokedAt} is not null`,
  }).from(credentials).where(scope(ownerId)).orderBy(desc(credentials.createdAt), desc(credentials.id));
}

export async function createPersonalToken({ db, ownerId, sessionId }: Identity, label: string) {
  const token = `tg_personal_${randomBytes(32).toString("base64url")}`;
  return db.transaction(async (tx) => {
    if (!await liveSession(tx, ownerId, sessionId)) throw new ChatError(401, "UNAUTHENTICATED", "Sign in again to continue.");
    const [row] = await tx.insert(credentials).values({
      ownerId, label, kind: "personal", scope: "personal", digest: digestCredential(token),
      expiresAt: sql`clock_timestamp() + interval '30 days'`,
    }).returning({ id: credentials.id, expires_at: credentials.expiresAt });
    return { ...row, token };
  });
}

export async function revokePersonalToken({ db, ownerId, sessionId }: Identity, id: string) {
  return db.transaction(async (tx) => {
    await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, ownerId)).for("update");
    if (!await liveSession(tx, ownerId, sessionId)) throw new ChatError(401, "UNAUTHENTICATED", "Sign in again to continue.");
    const owned = and(scope(ownerId), eq(credentials.id, id));
    const [row] = await tx.select({ id: credentials.id }).from(credentials).where(owned).for("update");
    if (!row) throw new ChatError(404, "NOT_FOUND", "That token is unavailable.");
    await tx.update(credentials).set({ revokedAt: sql`clock_timestamp()` }).where(and(owned, isNull(credentials.revokedAt)));
    await invalidatePreviews(tx, ownerId, and(eq(previews.mode, "personal"), eq(previews.binding, id)));
    return { revoked: true };
  });
}
