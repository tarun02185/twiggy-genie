import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { rateWindows } from "../db/schema";

export function requestSubject(request: Request): string {
  const forwarded = process.env.VERCEL === "1" ? request.headers.get("x-vercel-forwarded-for") : null;
  return forwarded && isIP(forwarded) ? forwarded : "unattributed";
}

/** One counted window per bucket and subject: a minute by default, or a calendar day (UTC) for shared usage caps. */
export async function consumeRateWindow(db: Database, bucket: string, subject: string, limit: number, period: "minute" | "day" = "minute") {
  const unit = sql.raw(period === "day" ? "'day'" : "'minute'");
  const span = sql.raw(period === "day" ? "interval '1 day'" : "interval '1 minute'");
  const subjectDigest = createHash("sha256").update("twiggy-rate\0").update(subject).digest();
  const [window] = await db.insert(rateWindows)
    .values({ bucket, subjectDigest, minute: sql`date_trunc(${unit}, statement_timestamp())` })
    .onConflictDoUpdate({
      target: [rateWindows.bucket, rateWindows.subjectDigest, rateWindows.minute],
      set: { hits: sql`least(${rateWindows.hits} + 1, ${limit + 1})` },
    })
    .returning({
      hits: rateWindows.hits,
      retryAfter: sql<number>`ceil(extract(epoch from ${rateWindows.minute} + ${span} - statement_timestamp()))::integer`,
    });
  return { allowed: window.hits <= limit, retryAfter: window.retryAfter };
}
