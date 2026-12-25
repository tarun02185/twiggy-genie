import { and, eq } from "drizzle-orm";
import { conversations } from "../db/schema";
import { ChatError, chatProblem, getWebContext } from "./chat-context";
import { problem } from "./http";
import { consumeRateWindow } from "./rate";
import { VoiceError, voiceConfigured, voiceEnabled } from "./voice";

/** Shared cap on provider calls across all customers, per UTC day. No automatic top-up exists. */
function dailyCap() {
  const raw = process.env.VOICE_DAILY_CAP?.trim();
  const value = raw ? Number(raw) : 300;
  return Number.isInteger(value) && value >= 0 ? value : 300;
}

/**
 * Signed-in web customers only, same origin, with the voice switch on. Each route has a
 * per-owner minute limit; calls that reach Sarvam also count against the shared daily cap.
 */
export async function voiceAccess(request: Request, bucket: string, perMinute: number, provider = true) {
  if (!voiceEnabled()) throw new VoiceError(404, "NOT_FOUND", "Voice is unavailable.");
  const identity = await getWebContext(request, true);
  if (provider && !voiceConfigured()) throw new VoiceError(503, "VOICE_UNAVAILABLE", "Voice is unavailable right now. Type your message instead.");
  const mine = await consumeRateWindow(identity.db, bucket, identity.ownerId, perMinute);
  if (!mine.allowed) throw new VoiceError(429, "RATE_LIMITED", "Voice is busy. Try again in a moment, or type your message.");
  return identity;
}

/** Reserve only after local validation and ownership checks, just before contacting the provider. */
export async function reserveVoiceCall(identity: Awaited<ReturnType<typeof getWebContext>>) {
  const shared = await consumeRateWindow(identity.db, "voice-daily", "all-customers", dailyCap(), "day");
  if (!shared.allowed) throw new VoiceError(503, "VOICE_QUOTA", "Voice has reached today's limit. Type your message instead.");
}

export async function ownedConversation(identity: Awaited<ReturnType<typeof getWebContext>>, id: string) {
  const [room] = await identity.db.select({ id: conversations.id, state: conversations.state }).from(conversations)
    .where(and(eq(conversations.ownerId, identity.ownerId), eq(conversations.id, id)));
  if (!room) throw new ChatError(404, "NOT_FOUND", "That conversation is unavailable.");
  return room;
}

export function voiceProblem(error: unknown) {
  if (error instanceof VoiceError) return problem(error.status, error.code, error.message);
  return chatProblem(error);
}
