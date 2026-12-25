import { z } from "zod";
import { privateJson, problem, readJson } from "../../../../server/http";
import { checkClip, issueVoiceDraft, MAX_CLIP_BYTES, transcribe } from "../../../../server/voice";
import { ownedConversation, reserveVoiceCall, voiceAccess, voiceProblem } from "../../../../server/voice-access";

export const runtime = "nodejs";
export const maxDuration = 30;

const browserDraft = z.strictObject({ conversation_id: z.uuid(), source: z.literal("browser") });

// P07.9: a short clip becomes an editable draft. Nothing is sent to Genie here, and the
// audio is held in memory for this request only.
export async function POST(request: Request) {
  try {
    const type = request.headers.get("content-type") ?? "";
    if (type.startsWith("application/json")) {
      // Browser speech recognition ran on the device; only a voice draft reference is issued.
      const identity = await voiceAccess(request, "voice-draft", 20, false);
      const input = browserDraft.safeParse(await readJson(request));
      if (!input.success) return problem(400, "INVALID_INPUT", "Send a valid voice draft request.");
      await ownedConversation(identity, input.data.conversation_id);
      return privateJson({ ok: true, data: { draft: issueVoiceDraft(identity, input.data.conversation_id, "browser") } });
    }
    if (!type.startsWith("multipart/form-data")) return problem(415, "UNSUPPORTED_AUDIO", "Send the recording as multipart audio.");
    if (Number(request.headers.get("content-length") ?? 0) > MAX_CLIP_BYTES + 65_536) {
      return problem(413, "CLIP_TOO_LARGE", "That recording is too long. Keep it under 20 seconds.");
    }
    const identity = await voiceAccess(request, "voice-transcribe", 8);
    const form = await request.formData().catch(() => null);
    const audio = form?.get("audio");
    const conversation = z.uuid().safeParse(form?.get("conversation_id"));
    const declared = Number(form?.get("duration_ms"));
    if (!(audio instanceof Blob) || !conversation.success) return problem(400, "INVALID_INPUT", "Send a recording for this conversation.");
    if (audio.size > MAX_CLIP_BYTES) return problem(413, "CLIP_TOO_LARGE", "That recording is too long. Keep it under 20 seconds.");
    await ownedConversation(identity, conversation.data);
    const bytes = Buffer.from(await audio.arrayBuffer());
    const clip = await checkClip(bytes, audio.type, declared);
    await reserveVoiceCall(identity);
    const result = await transcribe(bytes, clip.format);
    if (result.text.length < 2) return problem(422, "EMPTY_TRANSCRIPT", "I couldn't hear that clearly. Try again or type your message.");
    return privateJson({ ok: true, data: {
      text: result.text.slice(0, 2_000), uncertain: result.uncertain, latency_ms: result.latency_ms,
      draft: issueVoiceDraft(identity, conversation.data, "sarvam"),
    } });
  } catch (error) {
    return voiceProblem(error);
  }
}
