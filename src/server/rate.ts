import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { rateWindows } from "../db/schema";

export function requestSubject(request: Request): string {
  const forwarded = process.env.VERCEL === "1" ? request.headers.get("x-vercel-forwarded-for") : null;
  return forwarded && isIP(forwarded) ? forwarded : "unattributed";
}

export async function consumeRateWindow(db: Database, bucket: string, subject: string, limit: number) {
  const subjectDigest = createHash("sha256").update("twiggy-rate\0").update(subject).digest();
  const [window] = await db.insert(rateWindows)
    .values({ bucket, subjectDigest, minute: sql`date_trunc('minute', statement_timestamp())` })
    .onConflictDoUpdate({
      target: [rateWindows.bucket, rateWindows.subjectDigest, rateWindows.minute],
      set: { hits: sql`least(${rateWindows.hits} + 1, ${limit + 1})` },
    })
    .returning({
      hits: rateWindows.hits,
      retryAfter: sql<number>`ceil(extract(epoch from ${rateWindows.minute} + interval '1 minute' - statement_timestamp()))::integer`,
    });
  return { allowed: window.hits <= limit, retryAfter: window.retryAfter };
}
