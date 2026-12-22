import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { EvaluationProfileInput } from "../contracts/identity";
import type { Database } from "../db/client";
import { carts, conversations, credentials, profiles, session } from "../db/schema";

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
  if (!/^tg_genie_[A-Za-z0-9_-]{43}$/.test(token)) {
    const evalPrincipal = await resolveEvaluationPrincipal(db, token);
    return evalPrincipal && { ...evalPrincipal, allowed: true };
  }
  const [row] = await db.select({
    ownerId: profiles.id, credentialId: credentials.id, scope: credentials.scope,
    conversationId: credentials.conversationId, sessionId: credentials.sessionId,
  })
    .from(credentials)
    .innerJoin(profiles, and(eq(credentials.ownerId, profiles.id), eq(profiles.kind, "web")))
    .innerJoin(session, and(eq(credentials.sessionId, session.id), eq(session.userId, profiles.authUserId)))
    .where(and(
      eq(credentials.digest, digestCredential(token)), eq(credentials.kind, "genie"),
      isNull(credentials.revokedAt), gt(credentials.expiresAt, sql`statement_timestamp()`),
      gt(session.expiresAt, sql`statement_timestamp()`),
    ));
  return row ? { ...row, kind: "genie" as const, allowed: row.scope === "standard" } : null;
}

export type McpPrincipal = NonNullable<Awaited<ReturnType<typeof resolveDiscoveryPrincipal>>>;
