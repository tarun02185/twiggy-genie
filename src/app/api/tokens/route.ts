import { z } from "zod";
import { chatProblem, getWebContext } from "../../../server/chat-context";
import { privateJson, problem, readJson } from "../../../server/http";
import { createPersonalToken, listPersonalTokens } from "../../../server/personal-tokens";
import { consumeRateWindow } from "../../../server/rate";

const tokenInput = z.strictObject({ label: z.string().trim().min(1).max(40).regex(/^[^\p{C}]+$/u) });

export async function GET(request: Request) {
  try {
    return privateJson({ tokens: await listPersonalTokens(await getWebContext(request)) });
  } catch (error) {
    return chatProblem(error);
  }
}

export async function POST(request: Request) {
  try {
    const identity = await getWebContext(request, true);
    const parsed = tokenInput.safeParse(await readJson(request));
    if (!parsed.success) return problem(400, "INVALID_INPUT", "Enter a label between 1 and 40 printable characters.");
    const rate = await consumeRateWindow(identity.db, "personal-token", identity.ownerId, 10);
    if (!rate.allowed) return problem(429, "RATE_LIMITED", "Try again after the current window.", { "Retry-After": String(rate.retryAfter) });
    return privateJson(await createPersonalToken(identity, parsed.data.label), 201);
  } catch (error) {
    return chatProblem(error);
  }
}
