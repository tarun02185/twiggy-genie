import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { detectLocale } from "../../../../ai/hinglish";
import { speechSummary } from "../../../../ai/speech-summary";
import { conversationState } from "../../../../contracts/chat";
import { turns } from "../../../../db/schema";
import { privateJson, problem, readJson } from "../../../../server/http";
import { synthesize } from "../../../../server/voice";
import { ownedConversation, reserveVoiceCall, voiceAccess, voiceProblem } from "../../../../server/voice-access";

export const runtime = "nodejs";
export const maxDuration = 30;

const input = z.strictObject({ conversation_id: z.uuid(), turn_id: z.uuid() });
const hinglishOn = () => /^(?:1|true|on|yes)$/i.test(process.env.ENABLE_HINGLISH?.trim() ?? "");

// P07.9: Listen for one completed reply the customer owns. The spoken text is built here
// from that turn's verified facts; this is not a general text-to-speech service.
export async function POST(request: Request) {
  try {
    const identity = await voiceAccess(request, "voice-speak", 15);
    const parsed = input.safeParse(await readJson(request));
    if (!parsed.success) return problem(400, "INVALID_INPUT", "Choose a reply to read aloud.");
    const room = await ownedConversation(identity, parsed.data.conversation_id);
    const [turn] = await identity.db.select({ userText: turns.userText, assistantText: turns.assistantText, result: turns.result, status: turns.status })
      .from(turns).where(and(eq(turns.ownerId, identity.ownerId), eq(turns.conversationId, room.id), eq(turns.id, parsed.data.turn_id)));
    if (!turn || turn.status !== "complete") return problem(404, "NOT_FOUND", "That reply is unavailable.");
    const current = conversationState.safeParse(room.state);
    const locale = hinglishOn() && detectLocale(turn.userText, current.success ? current.data.locale : "en") === "hi-Latn" ? "hi" : "en";
    const summary = speechSummary({ assistant_text: turn.assistantText, result: turn.result }, locale);
    if (!summary) return problem(422, "NOTHING_TO_READ", "There's nothing to read aloud for this reply.");
    await reserveVoiceCall(identity);
    const spoken = await synthesize(summary.speech, summary.locale);
    return privateJson({ ok: true, data: {
      display: summary.display, locale: summary.locale, mime: spoken.mime, audio: spoken.audio.toString("base64"), latency_ms: spoken.latency_ms,
    } });
  } catch (error) {
    return voiceProblem(error);
  }
}
