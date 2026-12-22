import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { getDatabase, type Database } from "../db/client";
import * as schema from "../db/schema/auth";

export function authOrigin(): string {
  const origin = process.env.APP_ORIGIN;
  const parsed = origin ? URL.parse(origin) : null;
  const loopback = parsed && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (
    !origin || !parsed || origin !== parsed.origin || process.env.BETTER_AUTH_URL !== origin ||
    !(parsed.protocol === "https:" || (parsed.protocol === "http:" && loopback))
  ) {
    throw new Error("Configure APP_ORIGIN and BETTER_AUTH_URL with the same trusted origin.");
  }
  return origin;
}

function createAuth(db: Database, origin: string, secret: string) {
  return betterAuth({
    baseURL: origin,
    secret,
    database: drizzleAdapter(db, { provider: "pg", schema, transaction: true }),
    trustedOrigins: [origin],
    emailAndPassword: { enabled: true, autoSignIn: false, minPasswordLength: 8, maxPasswordLength: 128 },
    session: {
      expiresIn: 7 * 24 * 60 * 60,
      disableSessionRefresh: true,
      cookieCache: { enabled: false },
    },
    advanced: {
      useSecureCookies: origin.startsWith("https:"),
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", path: "/" },
      ipAddress: { disableIpTracking: true },
    },
    rateLimit: { enabled: false },
    logger: { disabled: true },
  });
}

let runtimeAuth: ReturnType<typeof createAuth> | undefined;

export function getAuth() {
  if (runtimeAuth) return runtimeAuth;
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32 || secret.startsWith("REPLACE_")) {
    throw new Error("Configure BETTER_AUTH_SECRET with a random server secret.");
  }
  runtimeAuth = createAuth(getDatabase(), authOrigin(), secret);
  return runtimeAuth;
}

export type BrowserPrincipal = Readonly<{ authUserId: string; sessionId: string }>;

export async function readBrowserSession(headers: Headers) {
  return getAuth().api.getSession({ headers });
}

export async function readBrowserPrincipal(headers: Headers): Promise<BrowserPrincipal | null> {
  const current = await readBrowserSession(headers);
  return current ? { authUserId: current.user.id, sessionId: current.session.id } : null;
}
