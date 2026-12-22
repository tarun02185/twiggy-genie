import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST } from "../../../src/app/api/eval/token/route";
import { createDatabase, getDatabase } from "../../../src/db/client";
import { carts, credentials, profiles } from "../../../src/db/schema";
import { digestCredential, resolveEvaluationPrincipal } from "../../../src/server/credentials";
import { consumeRateWindow, requestSubject } from "../../../src/server/rate";
import { testDatabaseUrl } from "../database";

const origin = "http://127.0.0.1:3100";
const valid = { city: "Bengaluru", diet: "veg", allergens: ["Peanuts"] };

function issue(body: unknown, headers: Record<string, string> = {}) {
  return POST(new Request(`${origin}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  }));
}

describe.skipIf(!testDatabaseUrl)("evaluation identities in PostgreSQL", () => {
  let observer: ReturnType<typeof createDatabase>;

  beforeAll(() => {
    vi.stubEnv("DATABASE_URL", testDatabaseUrl!);
    vi.stubEnv("VERCEL", "");
    observer = createDatabase(testDatabaseUrl!);
  });

  afterAll(async () => {
    await Promise.all([observer.pool.end(), getDatabase().$client.end()]);
    vi.unstubAllEnvs();
  });

  it("gives identical requests different owners, credentials, and empty carts", async () => {
    const responses = await Promise.all([issue(valid), issue(valid)]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(responses[0].headers.get("cache-control")).toBe("no-store");
    const first = await responses[0].json();
    const second = await responses[1].json();
    expect(Object.keys(first)).toEqual(["token"]);
    expect(Object.keys(second)).toEqual(["token"]);
    expect(first.token).not.toBe(second.token);
    const one = await resolveEvaluationPrincipal(observer.db, first.token);
    const two = await resolveEvaluationPrincipal(observer.db, second.token);
    expect(one?.ownerId).toBeTruthy();
    expect(two?.ownerId).toBeTruthy();
    expect(one?.ownerId).not.toBe(two?.ownerId);

    for (const [token, principal] of [[first.token, one!], [second.token, two!]] as const) {
      const [profile] = await observer.db.select().from(profiles).where(eq(profiles.id, principal.ownerId));
      expect(profile).toMatchObject({ authUserId: null, kind: "eval", address: null, budgetPaise: null, allergens: ["peanut"] });
      const [cart] = await observer.db.select().from(carts).where(eq(carts.ownerId, principal.ownerId));
      expect(cart).toMatchObject({ version: 0, restaurantId: null, hard: {} });
      const [credential] = await observer.db.select().from(credentials).where(eq(credentials.id, principal.credentialId));
      expect(credential.digest.equals(digestCredential(token))).toBe(true);
      expect(credential.expiresAt.getTime() - credential.createdAt.getTime()).toBe(86_400_000);
    }
  });

  it("supports all diet values and stores zero separately from no budget", async () => {
    for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) {
      const response = await issue({ ...valid, diet, budget: 0 });
      expect(response.status).toBe(200);
      const { token } = await response.json();
      const principal = await resolveEvaluationPrincipal(observer.db, token);
      const [saved] = await observer.db.select().from(profiles).where(eq(profiles.id, principal!.ownerId));
      expect(saved).toMatchObject({ diet, budgetPaise: 0 });
    }
  });

  it.each([
    { allergens: ["unlisted"] }, { city: "London" }, { role: "admin" },
    { budget: -1 }, { budget: null }, { owner_id: "someone-else" },
  ])("rejects invalid evaluation profile fields %#", async (override) => {
    expect((await issue({ ...valid, ...override })).status).toBe(400);
  });

  it("requires JSON and rejects expired and revoked credentials", async () => {
    expect((await issue(valid, { "content-type": "text/plain" })).status).toBe(400);
    const { token: expired } = await (await issue(valid)).json();
    const { token: revoked } = await (await issue(valid)).json();
    const old = await resolveEvaluationPrincipal(observer.db, expired);
    const disabled = await resolveEvaluationPrincipal(observer.db, revoked);
    await observer.db.update(credentials)
      .set({ createdAt: sql`now() - interval '2 days'`, expiresAt: sql`now() - interval '1 day'` })
      .where(eq(credentials.id, old!.credentialId));
    await observer.db.update(credentials).set({ revokedAt: sql`now()` }).where(eq(credentials.id, disabled!.credentialId));
    expect(await resolveEvaluationPrincipal(observer.db, expired)).toBeNull();
    expect(await resolveEvaluationPrincipal(observer.db, revoked)).toBeNull();
  });

  it("counts concurrent requests in one window and ignores forwarded IP claims locally", async () => {
    const request = new Request(origin, { headers: { "x-forwarded-for": "203.0.113.55" } });
    expect(requestSubject(request)).toBe(requestSubject(new Request(origin)));

    const bucket = `test-${randomUUID()}`;
    const windows = await Promise.all(Array.from({ length: 8 }, () =>
      consumeRateWindow(observer.db, bucket, "same-subject", 3),
    ));
    expect(windows.filter((entry) => entry.allowed)).toHaveLength(3);
    expect(windows.every((entry) => entry.retryAfter >= 1 && entry.retryAfter <= 60)).toBe(true);
  });
});
