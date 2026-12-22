import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { EvaluationProfileInput } from "../contracts/identity";
import type { Database } from "../db/client";
import { carts, conversations, credentials, previews, profiles, session } from "../db/schema";
import type { Transaction } from "../commerce/catalogue";

export function digestCredential(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

export async function createEvaluationIdentity(db: Database, input: EvaluationProfileInput): Promise<string> {
  const token = `tg_eval_${randomBytes(32).toString("base64url")}`;
  await db.transaction(async (transaction) => {
    const [profile] = await transaction.insert(profiles).values({
      kind: "eval",
      city: input.city,
      diet: input.diet,
      allergens: input.allergens,
      budgetPaise: input.budget === undefined ? null : input.budget * 100,
    }).returning({ id: profiles.id });
    await transaction.insert(carts).values({ ownerId: profile.id });
    await transaction.insert(credentials).values({
      ownerId: profile.id,
      kind: "eval",
      scope: "eval",
      digest: digestCredential(token),
      expiresAt: sql`now() + interval '24 hours'`,
    });
  });
  return token;
}

export async function resolveEvaluationPrincipal(db: Database, token: string) {
  if (!/^tg_eval_[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [row] = await db.select({ ownerId: profiles.id, credentialId: credentials.id })
    .from(credentials)
    .innerJoin(profiles, and(eq(credentials.ownerId, profiles.id), eq(profiles.kind, "eval")))
    .where(and(
      eq(credentials.digest, digestCredential(token)),
      eq(credentials.kind, "eval"),
      eq(credentials.scope, "eval"),
      isNull(credentials.revokedAt),
      gt(credentials.expiresAt, sql`statement_timestamp()`),
    ));
  return row ? { ...row, kind: "eval" as const } : null;
}

export async function issueDiscoveryCredential(db: Database, ownerId: string, sessionId: string, conversationId?: string) {
  const token = `tg_genie_${randomBytes(32).toString("base64url")}`;
  return db.transaction(async (tx) => {
    const [active] = await tx.select({ id: profiles.id }).from(profiles)
      .innerJoin(session, and(eq(session.userId, profiles.authUserId), eq(session.id, sessionId)))
      .leftJoin(conversations, and(eq(conversations.ownerId, profiles.id), conversationId ? eq(conversations.id, conversationId) : sql`false`))
      .where(and(eq(profiles.id, ownerId), eq(profiles.kind, "web"), gt(session.expiresAt, sql`statement_timestamp()`),
        conversationId ? eq(conversations.id, conversationId) : undefined))
      .for("share", { of: session });
    if (!active) return null;
    await tx.insert(credentials).values({
      ownerId, kind: "genie", scope: "standard", sessionId, conversationId, digest: digestCredential(token),
      expiresAt: sql`now() + interval '90 seconds'`,
    });
    return token;
  });
}

export async function resolveDiscoveryPrincipal(db: Database, token: string) {
  if (/^tg_personal_[A-Za-z0-9_-]{43}$/.test(token)) {
    const [row] = await db.select({ ownerId: profiles.id, credentialId: credentials.id })
      .from(credentials).innerJoin(profiles, and(eq(credentials.ownerId, profiles.id), eq(profiles.kind, "web")))
      .where(and(eq(credentials.digest, digestCredential(token)), eq(credentials.kind, "personal"),
        eq(credentials.scope, "personal"), isNull(credentials.revokedAt), gt(credentials.expiresAt, sql`clock_timestamp()`)));
    return row ? { ...row, kind: "personal" as const, allowed: true } : null;
  }
  if (!/^tg_genie_[A-Za-z0-9_-]{43}$/.test(token)) {
    const evalPrincipal = await resolveEvaluationPrincipal(db, token);
    return evalPrincipal && { ...evalPrincipal, allowed: true };
  }
  const [row] = await db.select({
    ownerId: profiles.id, credentialId: credentials.id, scope: credentials.scope,
    conversationId: credentials.conversationId, sessionId: credentials.sessionId, reviewId: credentials.reviewId,
  })
    .from(credentials)
    .innerJoin(profiles, and(eq(credentials.ownerId, profiles.id), eq(profiles.kind, "web")))
    .innerJoin(session, and(eq(credentials.sessionId, session.id), eq(session.userId, profiles.authUserId)))
    .where(and(
      eq(credentials.digest, digestCredential(token)), eq(credentials.kind, "genie"),
      isNull(credentials.revokedAt), gt(credentials.expiresAt, sql`statement_timestamp()`),
      gt(session.expiresAt, sql`statement_timestamp()`),
    ));
  return row ? { ...row, kind: "genie" as const, allowed: row.scope === "standard" || row.scope === "place" } : null;
}

export type McpPrincipal = NonNullable<Awaited<ReturnType<typeof resolveDiscoveryPrincipal>>>;

export async function liveSession(tx: Transaction, ownerId: string, sessionId: string) {
  const [row] = await tx.select({ id: session.id }).from(session)
    .innerJoin(profiles, eq(profiles.authUserId, session.userId))
    .where(and(eq(profiles.id, ownerId), eq(session.id, sessionId), gt(session.expiresAt, sql`clock_timestamp()`)))
    .for("share", { of: session });
  return Boolean(row);
}

export async function liveCredential(tx: Transaction, principal: McpPrincipal) {
  if (principal.kind === "genie" && (!principal.sessionId || !await liveSession(tx, principal.ownerId, principal.sessionId))) return false;
  const [active] = await tx.select({ id: credentials.id }).from(credentials).where(and(
    eq(credentials.ownerId, principal.ownerId), eq(credentials.id, principal.credentialId), eq(credentials.kind, principal.kind),
    isNull(credentials.revokedAt), gt(credentials.expiresAt, sql`clock_timestamp()`),
  )).for("share");
  return Boolean(active);
}

export function genieBinding(sessionId: string, conversationId: string) {
  return `genie:${sessionId}:${conversationId}`;
}

export async function issuePlacementCredential(db: Database, ownerId: string, sessionId: string, reviewId: string) {
  return db.transaction(async (tx) => {
    const [profile] = await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, ownerId)).for("update");
    if (!profile || !await liveSession(tx, ownerId, sessionId)) return null;
    const [review] = await tx.select().from(previews).where(and(
      eq(previews.ownerId, ownerId), eq(previews.id, reviewId), eq(previews.mode, "genie"), eq(previews.status, "open"),
      eq(previews.approved, previews.required), gt(previews.expiresAt, sql`clock_timestamp()`),
    )).for("update");
    if (!review?.conversationId || !review.encryptedToken || review.binding !== genieBinding(sessionId, review.conversationId)) return null;
    const token = `tg_genie_${randomBytes(32).toString("base64url")}`;
    await tx.insert(credentials).values({
      ownerId, kind: "genie", scope: "place", sessionId, conversationId: review.conversationId, reviewId,
      digest: digestCredential(token), expiresAt: sql`clock_timestamp() + interval '90 seconds'`,
    });
    return { token, encrypted: review.encryptedToken };
  });
}
