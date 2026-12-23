import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as getAuthSession, POST as authentication } from "../../../src/app/api/auth/[...all]/route";
import { POST as createEvaluationToken } from "../../../src/app/api/eval/token/route";
import { GET as getProfile, PUT as putProfile } from "../../../src/app/api/profile/route";
import { getDatabase } from "../../../src/db/client";
import { testDatabaseUrl } from "../database";

const origin = "http://127.0.0.1:3100";
const initial = { city: "Bengaluru", address: "  Example Road  ", diet: "jain", allergens: ["Tree nuts"] };

function request(path: string, method = "GET", body?: unknown, cookie?: string, requestOrigin = origin) {
  const headers = new Headers({ origin: requestOrigin });
  if (cookie) headers.set("cookie", cookie);
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request(`${origin}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

function userDetails() {
  return {
    name: " Demo Diner ",
    email: `diner-${randomUUID()}@example.com`,
    password: ` ${randomUUID()} `,
  };
}

async function signIn(user: ReturnType<typeof userDetails>) {
  const response = await authentication(request("/api/auth/sign-in/email", "POST", {
    email: user.email,
    password: user.password,
  }));
  expect(response.status).toBe(200);
  expect(Object.keys(await response.json())).toEqual(["user"]);
  const cookie = response.headers.getSetCookie()[0];
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toMatch(/SameSite=Lax/i);
  return cookie.split(";", 1)[0];
}

describe.skipIf(!testDatabaseUrl)("signed-in identity and profile in PostgreSQL", () => {
  beforeAll(() => {
    vi.stubEnv("DATABASE_URL", testDatabaseUrl!);
    vi.stubEnv("APP_ORIGIN", origin);
    vi.stubEnv("BETTER_AUTH_URL", origin);
    vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
    vi.stubEnv("VERCEL", "");
  });

  afterAll(async () => {
    await getDatabase().$client.end();
    vi.unstubAllEnvs();
  });

  it("requires cookie sign-in after signup and never returns session credentials in JSON", async () => {
    const person = userDetails();
    const signup = await authentication(request("/api/auth/sign-up/email", "POST", {
      ...person, email: ` ${person.email} `,
    }));
    expect(signup.status).toBe(200);
    expect(signup.headers.getSetCookie()).toEqual([]);
    expect(await signup.json()).toMatchObject({ user: { name: "Demo Diner" } });

    const trimmed = await authentication(request("/api/auth/sign-in/email", "POST", {
      email: person.email, password: person.password.trim(),
    }));
    expect(trimmed.status).toBe(401);

    const cookie = await signIn(person);
    const session = await getAuthSession(request("/api/auth/get-session", "GET", undefined, cookie));
    const data = await session.json();
    expect(data.user.email).toBe(person.email);
    expect(data.session).toHaveProperty("id");
    expect(data.session).not.toHaveProperty("token");
    const timeToExpiry = new Date(data.session.expiresAt).getTime() - Date.now();
    expect(timeToExpiry).toBeGreaterThan(7 * 86_400_000 - 60_000);
    expect(timeToExpiry).toBeLessThanOrEqual(7 * 86_400_000);
    expect(session.headers.get("cache-control")).toBe("no-store");
  });

  it("isolates profiles and requires the current revision for an edit", async () => {
    const first = userDetails();
    const second = userDetails();
    for (const person of [first, second]) {
      expect((await authentication(request("/api/auth/sign-up/email", "POST", person))).status).toBe(200);
    }
    const one = await signIn(first);
    const two = await signIn(second);
    expect(await (await getProfile(request("/api/profile", "GET", undefined, two))).json()).toEqual({ onboarding_required: true });

    const created = await putProfile(request("/api/profile", "PUT", initial, one));
    expect(created.status).toBe(200);
    expect(await created.json()).toEqual({
      city: "Bengaluru", address: "Example Road", diet: "jain", allergens: ["tree_nut"],
      budget: null, lat: null, lng: null, revision: 0,
    });
    const secondSaved = await putProfile(request("/api/profile", "PUT", { ...initial, city: "Mumbai", diet: "eggetarian", budget: 0 }, two));
    expect(secondSaved.status).toBe(200);

    const competing = await Promise.all([
      putProfile(request("/api/profile", "PUT", { ...initial, diet: "veg", revision: 0 }, one)),
      putProfile(request("/api/profile", "PUT", { ...initial, diet: "nonveg", revision: 0 }, one)),
    ]);
    expect(competing.map((response) => response.status).sort()).toEqual([200, 409]);
    expect((await putProfile(request("/api/profile", "PUT", { ...initial, owner_id: second.email }, one))).status).toBe(400);
    expect(await (await getProfile(request("/api/profile", "GET", undefined, two))).json())
      .toMatchObject({ city: "Mumbai", diet: "eggetarian", budget: 0, revision: 0 });
  });

  it("keeps the original account and credentials when the same email is registered again", async () => {
    const person = userDetails();
    const first = await authentication(request("/api/auth/sign-up/email", "POST", person));
    expect(first.status).toBe(200);
    const { user: original } = await first.json();

    const otherPassword = randomUUID();
    const duplicate = await authentication(request("/api/auth/sign-up/email", "POST", {
      ...person, name: "Second registration", password: otherPassword,
    }));
    expect(duplicate.headers.getSetCookie()).toEqual([]);
    const invalid = await authentication(request("/api/auth/sign-in/email", "POST", {
      email: person.email, password: otherPassword,
    }));
    expect(invalid.status).toBe(401);
    expect(invalid.headers.getSetCookie()).toEqual([]);
    const cookie = await signIn(person);
    const session = await getAuthSession(request("/api/auth/get-session", "GET", undefined, cookie));
    expect((await session.json()).user).toEqual(original);
  });

  it("rejects foreign origins and forged roles and invalidates a logged-out cookie", async () => {
    const person = userDetails();
    expect((await authentication(request("/api/auth/sign-up/email", "POST", {
      ...person, role: "admin",
    }))).status).toBe(400);
    expect((await authentication(request("/api/auth/sign-up/email", "POST", person))).status).toBe(200);
    const cookie = await signIn(person);
    const crossOrigin = await putProfile(request("/api/profile", "PUT", initial, cookie, "https://other.example.com"));
    expect(crossOrigin.status).toBe(403);
    expect((await authentication(request("/api/auth/sign-out", "POST", {}, cookie))).status).toBe(200);
    expect((await getProfile(request("/api/profile", "GET", undefined, cookie))).status).toBe(401);
    expect(await (await getAuthSession(request("/api/auth/get-session", "GET", undefined, cookie))).json()).toBeNull();
  });

  it("rejects evaluation bearers on the browser profile endpoint", async () => {
    const tokenResponse = await createEvaluationToken(request("/api/eval/token", "POST", {
      city: "Pune", diet: "veg", allergens: [],
    }));
    expect(tokenResponse.status).toBe(200);
    const { token } = await tokenResponse.json();
    const profile = await getProfile(new Request(`${origin}/api/profile`, {
      headers: { Authorization: `Bearer ${token}` },
    }));
    expect(profile.status).toBe(401);
  });
});
