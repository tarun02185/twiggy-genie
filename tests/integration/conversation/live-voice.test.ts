import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { getDatabase } from "../../../src/db/client";
import { testDatabaseUrl } from "../database";
import { resetSignupWindow } from "../recommend/support";
import { scenarioServer } from "./http";

// P07.9 live Sarvam check (opt-in: TWIGGY_LIVE_VOICE=1 with SARVAM_API_KEY). Spends a few
// paise of credits. Clips are synthetic speech made with Bulbul for this run (no personal
// audio); they go through the real /api/voice routes to Saaras V4 and back. Nothing is saved.
const live = process.env.TWIGGY_LIVE_VOICE === "1" && Boolean(process.env.SARVAM_API_KEY);

async function clip(text: string, language_code: string, speaker: string) {
  const response = await fetch("https://api.sarvam.ai/text-to-speech", {
    method: "POST", headers: { "api-subscription-key": process.env.SARVAM_API_KEY!, "Content-Type": "application/json" },
    body: JSON.stringify({ text, language_code, speaker, model: "bulbul:v4-flash", output_audio_codec: "wav", speech_sample_rate: 16000 }),
  });
  expect(response.status).toBe(200);
  const body = await response.json() as { audios: string[] };
  return Buffer.from(body.audios[0], "base64");
}

describe.skipIf(!testDatabaseUrl || !live)("P07.9 live Sarvam speech", { timeout: 120_000 }, () => {
  let http: Awaited<ReturnType<typeof scenarioServer>>;
  const rows: string[] = [];
  beforeAll(async () => { http = await scenarioServer(); });
  beforeEach(async () => {
    await resetSignupWindow();
    await getDatabase().execute(sql`delete from rate_windows where bucket like 'voice%'`);
    vi.stubEnv("ENABLE_VOICE", "1");
    vi.stubEnv("VOICE_PROVIDER", "");
    vi.stubEnv("ENABLE_HINGLISH", "1");
    vi.stubEnv("LLM_FALLBACK_PROVIDER", "");
  });
  afterAll(async () => {
    console.log(["P07.9 live Sarvam", ...rows].join("\n"));
    await http?.close();
  });

  it("transcribes real English and Hinglish clips into editable drafts, then reads a reply aloud", async () => {
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: [] });
    const headers = { Origin: http.origin, Cookie: owner.cookie };
    const cases = [
      { name: "english", audio: await clip("Show me two masala dosas under three hundred rupees, no peanuts please.", "en-IN", "simran_en_customer"),
        expect: [/masala dosa/i, /(?:two|2)/i, /(?:300|three hundred)/i, /peanut/i] },
      { name: "hinglish", audio: await clip("दो dosa मंगवा दो, मूंगफली नहीं।", "hi-IN", "ishita_enhi_customer"),
        expect: [/\b(?:do|2)\b/i, /dosa/i, /mangwa/i, /m[ou]+ngf?p?h?ali/i, /nahi/i] },
    ];
    for (const sample of cases) {
      const form = new FormData();
      form.append("conversation_id", owner.id);
      form.append("duration_ms", "1");
      form.append("audio", new Blob([new Uint8Array(sample.audio)], { type: "audio/wav" }), "clip.wav");
      const started = Date.now();
      const response = await fetch(http.origin + "/api/voice/transcribe", { method: "POST", headers, body: form });
      const body = await response.json() as { data?: { text: string; draft: string; latency_ms: number }; error?: { code: string } };
      rows.push(`stt ${sample.name} | ${response.status} | provider ${body.data?.latency_ms ?? "-"} ms | route ${Date.now() - started} ms | ${body.data?.text ?? body.error?.code}`);
      expect(response.status).toBe(200);
      for (const pattern of sample.expect) expect(body.data!.text).toMatch(pattern);
    }
    // Drafts only: no chat turn exists until the customer presses Send.
    expect((await owner.read()).turns).toHaveLength(0);

    const reply = await owner.send("Show dosa options");
    const started = Date.now();
    const spoken = await fetch(http.origin + "/api/voice/speak", { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ conversation_id: owner.id, turn_id: reply.last.id }) });
    const speech = await spoken.json() as { data?: { display: string; mime: string; audio: string; latency_ms: number } };
    rows.push(`tts en | ${spoken.status} | provider ${speech.data?.latency_ms ?? "-"} ms | route ${Date.now() - started} ms | ${speech.data?.display.slice(0, 60) ?? "-"}`);
    expect(spoken.status).toBe(200);
    expect(speech.data?.mime).toBe("audio/mpeg");
    expect(Buffer.from(speech.data!.audio, "base64").length).toBeGreaterThan(2_000);

    const hindi = await owner.send("dosa dikhao");
    const hiSpoken = await fetch(http.origin + "/api/voice/speak", { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ conversation_id: owner.id, turn_id: hindi.last.id }) });
    const hiSpeech = await hiSpoken.json() as { data?: { display: string; locale: string; latency_ms: number; audio: string } };
    rows.push(`tts hi | ${hiSpoken.status} | provider ${hiSpeech.data?.latency_ms ?? "-"} ms | ${hiSpeech.data?.display.slice(0, 60) ?? "-"}`);
    expect(hiSpeech.data?.locale).toBe("hi");
    expect(hiSpeech.data?.display).toMatch(/options mile\. Pehla: /);
  });
});
