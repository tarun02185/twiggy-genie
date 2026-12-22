import { evaluationProfileInput } from "../../../../contracts/identity";
import { getDatabase } from "../../../../db/client";
import { createEvaluationIdentity } from "../../../../server/credentials";
import { privateJson, problem, readJson } from "../../../../server/http";
import { consumeRateWindow, requestSubject } from "../../../../server/rate";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const parsed = evaluationProfileInput.safeParse(await readJson(request));
  if (!parsed.success) {
    const unknownAllergen = parsed.error.issues.some((issue) => issue.path[0] === "allergens" && issue.path.length > 1);
    return unknownAllergen
      ? problem(400, "UNKNOWN_ALLERGEN", "Use supported allergen names.")
      : problem(400, "INVALID_INPUT", "Provide a valid evaluation profile as JSON.");
  }

  try {
    const db = getDatabase();
    const rate = await consumeRateWindow(db, "eval_token", requestSubject(request), 60);
    if (!rate.allowed) {
      return problem(429, "RATE_LIMITED", "Try again after the current window.", { "Retry-After": String(rate.retryAfter) });
    }
    return privateJson({ token: await createEvaluationIdentity(db, parsed.data) });
  } catch {
    return problem(503, "UNAVAILABLE", "Evaluation token creation is temporarily unavailable.");
  }
}
