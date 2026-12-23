import { and, eq, sql } from "drizzle-orm";
import { invalidatePreviews } from "../../../../commerce/preview-state";
import { signInInput, signUpInput } from "../../../../contracts/identity";
import { getDatabase } from "../../../../db/client";
import { previews, profiles } from "../../../../db/schema";
import { authOrigin, getAuth, readBrowserSession } from "../../../../server/auth";
import { privateJson, readJson } from "../../../../server/http";
import { consumeRateWindow, requestSubject } from "../../../../server/rate";

export const runtime = "nodejs";

const signInPath = "/api/auth/sign-in/email";
const signUpPath = "/api/auth/sign-up/email";
const signOutPath = "/api/auth/sign-out";

function authError(status: number, code: string, message: string, headers?: HeadersInit) {
  return privateJson({ code, message }, status, headers);
}

function safeUser(user: { id: string; name: string; email: string }) {
  return { id: user.id, name: user.name, email: user.email };
}

export async function GET(request: Request): Promise<Response> {
  if (new URL(request.url).pathname !== "/api/auth/get-session") {
    return authError(404, "NOT_FOUND", "This authentication route is unavailable.");
  }

  try {
    const current = await readBrowserSession(request.headers);
    return privateJson(current ? {
      user: safeUser(current.user),
      session: { id: current.session.id, expiresAt: current.session.expiresAt },
    } : null);
  } catch {
    return authError(503, "UNAVAILABLE", "Authentication is temporarily unavailable.");
  }
}

export async function POST(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (![signInPath, signUpPath, signOutPath].includes(path)) {
    return authError(404, "NOT_FOUND", "This authentication route is unavailable.");
  }

  try {
    const origin = authOrigin();
    if (request.headers.get("origin") !== origin) {
      return authError(403, "ORIGIN_DENIED", "This request must come from Twiggy Genie.");
    }

    let body: unknown = {};
    if (path !== signOutPath) {
      const parsed = (path === signUpPath ? signUpInput : signInInput).safeParse(await readJson(request));
      if (!parsed.success) return authError(400, "INVALID_INPUT", "Check the account form fields.");
      body = parsed.data;
      const rate = await consumeRateWindow(getDatabase(), path, requestSubject(request), 30);
      if (!rate.allowed) {
        return authError(429, "RATE_LIMITED", "Try again after the current window.", { "Retry-After": String(rate.retryAfter) });
      }
    }

    const headers = new Headers(request.headers);
    const signedOut = path === signOutPath ? await readBrowserSession(headers) : null;
    headers.delete("content-length");
    headers.set("content-type", "application/json");
    const response = await getAuth().handler(new Request(new URL(path, origin), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }));

    if (response.status >= 500) return authError(503, "UNAVAILABLE", "Authentication is temporarily unavailable.");
    if (!response.ok) {
      if (path === signInPath) return authError(401, "INVALID_EMAIL_OR_PASSWORD", "Invalid email or password.");
      if (path === signUpPath && response.status === 400 && (await response.json()).code === "FAILED_TO_CREATE_SESSION") {
        return authError(503, "UNAVAILABLE", "Authentication is temporarily unavailable.");
      }
      return authError(response.status, "AUTH_FAILED", path === signUpPath
        ? "We couldn’t create this account. If you’ve signed up before, log in."
        : "The account request could not be completed.");
    }

    const outgoing = new Headers();
    for (const cookie of response.headers.getSetCookie()) outgoing.append("Set-Cookie", cookie);
    if (path === signOutPath) {
      if (signedOut) await getDatabase().transaction(async (tx) => {
        const [owner] = await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.authUserId, signedOut.user.id)).for("update");
        if (owner) await invalidatePreviews(tx, owner.id, and(eq(previews.mode, "genie"),
          eq(sql<string>`split_part(${previews.binding}, ':', 2)`, signedOut.session.id)));
      });
      return privateJson({ success: true }, response.status, outgoing);
    }

    const { user } = await response.json();
    return privateJson({ user: safeUser(user) }, response.status, outgoing);
  } catch {
    return authError(503, "UNAVAILABLE", "Authentication is temporarily unavailable.");
  }
}
