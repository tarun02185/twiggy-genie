import { and, eq } from "drizzle-orm";
import { getDatabase } from "../db/client";
import { carts, profiles } from "../db/schema";
import { authOrigin, readBrowserPrincipal } from "./auth";
import { resolveEvaluationPrincipal } from "./credentials";
import { privateJson, problem } from "./http";

export class ChatError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

export function chatProblem(error: unknown): Response {
  if (error instanceof ChatError) return privateJson({
    ok: false,
    error: { code: error.code, message: error.message, retryable: [429, 503].includes(error.status), details: error.details },
  }, error.status);
  return problem(503, "UNAVAILABLE", "Genie is temporarily unavailable.");
}

const credentialsError = () => new ChatError(401, "UNAUTHENTICATED", "Sign in or provide a valid evaluation bearer.");

export async function getChatContext(request: Request, mutation = false) {
  const db = getDatabase();
  const authorization = request.headers.get("authorization");
  const origin = request.headers.get("origin");
  if ((origin !== null && origin !== authOrigin()) || (mutation && authorization === null && origin === null)) {
    throw new ChatError(403, "ORIGIN_DENIED", "This request origin is unavailable.");
  }

  let identity:
    | { mode: "web"; ownerId: string; sessionId: string }
    | { mode: "eval"; ownerId: string; bearer: string };
  if (authorization !== null) {
    const bearer = /^Bearer ([^\s,]+)$/i.exec(authorization)?.[1];
    const principal = bearer ? await resolveEvaluationPrincipal(db, bearer) : null;
    if (!bearer || !principal) throw credentialsError();
    identity = { mode: "eval", ownerId: principal.ownerId, bearer };
  } else {
    const principal = await readBrowserPrincipal(request.headers);
    if (!principal) throw credentialsError();
    const [profile] = await db.select({ id: profiles.id }).from(profiles)
      .where(and(eq(profiles.kind, "web"), eq(profiles.authUserId, principal.authUserId)));
    if (!profile) throw new ChatError(403, "ONBOARDING_REQUIRED", "Complete your profile before starting a conversation.");
    identity = { mode: "web", ownerId: profile.id, sessionId: principal.sessionId };
  }
  const [owned] = await db.select({
    address: profiles.address, budgetPaise: profiles.budgetPaise, profileRevision: profiles.revision, cartVersion: carts.version,
    diet: profiles.diet, allergens: profiles.allergens, city: profiles.city,
  }).from(profiles).leftJoin(carts, eq(carts.ownerId, profiles.id)).where(eq(profiles.id, identity.ownerId));
  if (!owned) throw credentialsError();
  return { ...identity, db, address: owned.address, profileRevision: owned.profileRevision,
    diet: owned.diet, allergens: owned.allergens, city: owned.city,
    budget: owned.budgetPaise === null ? null : owned.budgetPaise / 100, cartVersion: owned.cartVersion ?? 0 };
}

export type ChatContext = Awaited<ReturnType<typeof getChatContext>>;

export async function getWebContext(request: Request, mutation = false) {
  const context = await getChatContext(request, mutation);
  if (context.mode !== "web") throw new ChatError(401, "UNAUTHENTICATED", "Sign in to continue.");
  return context;
}
