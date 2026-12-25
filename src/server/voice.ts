// P07.9 voice (approved bonus B2). Sarvam Saaras V4 turns a short clip into an
// editable draft and Bulbul V4 Flash reads a server-built summary. Audio stays in
// memory for one request: it is never stored, logged, traced or sent to a model.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const on = (value: string | undefined) => /^(?:1|true|on|yes)$/i.test(value?.trim() ?? "");
export const voiceEnabled = () => on(process.env.ENABLE_VOICE);

export const MAX_CLIP_BYTES = 2 * 1024 * 1024;
export const MAX_CLIP_MS = 20_000;
/** Small allowance for the recorder's stop latency. */
const CLIP_GRACE_MS = 750;
const DRAFT_TTL_MS = 30 * 60_000;
const SARVAM = "https://api.sarvam.ai";
const TIMEOUT_MS = 15_000;

export class VoiceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

// ---- Voice draft reference -------------------------------------------------------------
// A short-lived, signed reference bound to owner, session and thread. It marks a chat
// submission as voice-originated on the server; it never grants anything.

function draftKey() {
  const raw = process.env.PREVIEW_KEY ?? "";
  const decoded = Buffer.from(raw, "base64");
  if (decoded.length !== 32) throw new Error("Configure a 32-byte PREVIEW_KEY.");
  return createHmac("sha256", decoded).update("twiggy-voice-draft-v1").digest();
}

type DraftClaims = { o: string; s: string; c: string; e: number; src: "sarvam" | "browser"; n: string };
const sign = (body: string) => createHmac("sha256", draftKey()).update(body).digest("base64url");

export function issueVoiceDraft(owner: { ownerId: string; sessionId: string }, conversationId: string, source: DraftClaims["src"], now = Date.now()) {
  const claims: DraftClaims = { o: owner.ownerId, s: owner.sessionId, c: conversationId, e: now + DRAFT_TTL_MS, src: source, n: randomBytes(9).toString("base64url") };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function verifyVoiceDraft(token: string, owner: { ownerId: string; sessionId: string }, conversationId: string, now = Date.now()) {
  const [body, mac, extra] = token.split(".");
  if (!body || !mac || extra !== undefined) return null;
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as DraftClaims;
    if (claims.o !== owner.ownerId || claims.s !== owner.sessionId || claims.c !== conversationId || !(claims.e > now)) return null;
    return claims;
  } catch {
    return null;
  }
}

// ---- Clip validation -------------------------------------------------------------------

export type ClipFormat = "audio/webm" | "audio/ogg" | "audio/mp4" | "audio/wav";
const aliases = new Map<string, ClipFormat>([["audio/x-wav", "audio/wav"], ["audio/wave", "audio/wav"], ["audio/m4a", "audio/mp4"], ["audio/x-m4a", "audio/mp4"]]);

// Inspect the actual uploaded audio in memory, including streaming WebM recordings
// without a duration header. Recorder time is an additional upper bound only.
export async function checkClip(bytes: Buffer, declaredType: string, declaredMs: number) {
  const { BufferSource, Input, MP4, OGG, WAVE, WEBM } = await import("mediabunny");
  const formats = { "audio/webm": WEBM, "audio/ogg": OGG, "audio/mp4": MP4, "audio/wav": WAVE };
  const base = declaredType.split(";", 1)[0].trim().toLowerCase();
  const format = Object.hasOwn(formats, base) ? base as ClipFormat : aliases.get(base);
  const unsupported = () => new VoiceError(415, "UNSUPPORTED_AUDIO", "That recording format isn't supported. Type your message instead.");
  const tooLong = () => new VoiceError(413, "CLIP_TOO_LONG", "That recording is too long. Keep it under 20 seconds.");
  if (!format || bytes.length < 12) throw unsupported();
  if (bytes.length > MAX_CLIP_BYTES) throw new VoiceError(413, "CLIP_TOO_LARGE", "That recording is too long. Keep it under 20 seconds.");
  if (!Number.isFinite(declaredMs) || declaredMs <= 0 || declaredMs > MAX_CLIP_MS + CLIP_GRACE_MS) throw tooLong();
  const input = new Input({ source: new BufferSource(bytes), formats: [formats[format]] });
  try {
    const tracks = await input.getTracks();
    if (tracks.length !== 1 || !tracks[0].isAudioTrack()) throw unsupported();
    const track = tracks[0];
    const milliseconds = Math.round(((await track.computeDuration()) - (await track.getFirstTimestamp())) * 1000);
    if (!Number.isFinite(milliseconds) || milliseconds <= 0) throw unsupported();
    if (milliseconds > MAX_CLIP_MS + CLIP_GRACE_MS) throw tooLong();
    return { format, milliseconds };
  } catch (error) {
    if (error instanceof VoiceError) throw error;
    throw unsupported();
  } finally {
    input.dispose();
  }
}

// ---- Provider --------------------------------------------------------------------------

/** Test and local browser fixtures only; never on Vercel or in production. */
function fixtureVoice() {
  return process.env.VOICE_PROVIDER === "fixture" && process.env.VERCEL !== "1"
    && (process.env.NODE_ENV === "test" || (process.env.NODE_ENV === "development" && process.env.TWIGGY_E2E_FIXTURE === "1"));
}

export const voiceConfigured = () => fixtureVoice() || Boolean(process.env.SARVAM_API_KEY?.trim());

function providerError(status: number): VoiceError {
  if (status === 402) return new VoiceError(503, "VOICE_QUOTA", "Voice is unavailable right now. Type your message instead.");
  if (status === 429) return new VoiceError(429, "VOICE_BUSY", "Voice is busy. Try again in a moment, or type your message.");
  if (status === 400 || status === 415 || status === 422) return new VoiceError(422, "UNSUPPORTED_AUDIO", "That recording couldn't be read. Try again or type your message.");
  return new VoiceError(503, "VOICE_UNAVAILABLE", "Voice is unavailable right now. Type your message instead.");
}

async function sarvam(path: string, init: RequestInit) {
  const key = process.env.SARVAM_API_KEY?.trim();
  if (!key) throw new VoiceError(503, "VOICE_UNAVAILABLE", "Voice is unavailable right now. Type your message instead.");
  let response: Response;
  try {
    response = await fetch(SARVAM + path, { ...init, headers: { ...init.headers, "api-subscription-key": key }, redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new VoiceError(503, "VOICE_UNAVAILABLE", "Voice is unavailable right now. Type your message instead.");
  }
  // Provider error bodies are not passed on: they can echo request details.
  if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw providerError(response.status); }
  return response.json() as Promise<Record<string, unknown>>;
}

export type Transcript = { text: string; language: string | null; uncertain: boolean; latency_ms: number };

/** Saaras V4 with automatic language detection; `translit` keeps Hindi in Roman script. */
export async function transcribe(bytes: Buffer, format: ClipFormat): Promise<Transcript> {
  const started = Date.now();
  if (fixtureVoice()) {
    // Browser fixtures send a valid container header followed by a marker and the words.
    const marker = bytes.indexOf("TGVOICE:");
    const words = marker < 0 ? "" : bytes.subarray(marker + 8).toString("utf8");
    const failure = /^!(\d{3})$/.exec(words);
    if (failure) throw providerError(Number(failure[1]));
    return { text: words.trim(), language: null, uncertain: false, latency_ms: Date.now() - started };
  }
  const form = new FormData();
  const extension = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/wav": "wav" }[format];
  form.append("file", new Blob([new Uint8Array(bytes)], { type: format }), `clip.${extension}`);
  form.append("model", "saaras:v4");
  form.append("mode", "translit");
  form.append("language_code", "unknown");
  const body = await sarvam("/speech-to-text", { method: "POST", body: form });
  const text = typeof body.transcript === "string" ? body.transcript.trim() : "";
  const probability = typeof body.language_probability === "number" ? body.language_probability : 1;
  return { text, language: typeof body.language_code === "string" ? body.language_code : null, uncertain: probability < 0.5, latency_ms: Date.now() - started };
}

const speakers = { en: "simran_en_customer", hi: "ishita_enhi_customer" } as const;

/** Bulbul V4 Flash. Returns MP3 bytes; the text is always a bounded server-built summary. */
export async function synthesize(text: string, locale: "en" | "hi"): Promise<{ audio: Buffer; mime: string; latency_ms: number }> {
  const started = Date.now();
  if (fixtureVoice()) return { audio: silentWav(), mime: "audio/wav", latency_ms: Date.now() - started };
  const body = await sarvam("/text-to-speech", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: text.slice(0, 500), language_code: locale === "hi" ? "hi-IN" : "en-IN", model: "bulbul:v4-flash",
      speaker: speakers[locale], output_audio_codec: "mp3" }),
  });
  const audio = Array.isArray(body.audios) && typeof body.audios[0] === "string" ? Buffer.from(body.audios[0], "base64") : null;
  if (!audio?.length) throw new VoiceError(503, "VOICE_UNAVAILABLE", "Voice is unavailable right now.");
  return { audio, mime: "audio/mpeg", latency_ms: Date.now() - started };
}

/** A quarter second of 8 kHz silence for browser fixtures. */
function silentWav() {
  const samples = 2_000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0, "latin1"); wav.writeUInt32LE(36 + samples * 2, 4); wav.write("WAVEfmt ", 8, "latin1");
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8_000, 24);
  wav.writeUInt32LE(16_000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36, "latin1"); wav.writeUInt32LE(samples * 2, 40);
  return wav;
}
