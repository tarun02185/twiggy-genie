import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { EvaluationProfileInput } from "../contracts/identity";
import type { Database } from "../db/client";
import { carts, credentials, profiles } from "../db/schema";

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
