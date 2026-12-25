import { silentClip } from "../audio";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hindiNumber, speechSummary } from "../../src/ai/speech-summary";
import type { ChatResult } from "../../src/contracts/chat";
import { checkClip, issueVoiceDraft, verifyVoiceDraft } from "../../src/server/voice";

const owner = { ownerId: "7d1c3a52-4f0e-4b8e-9a1d-1e2f3a4b5c6d", sessionId: "session-a" };
const room = "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b";
const empty: ChatResult = { offers: [], cart: null, error: null };
const cart = (items: [string, number, number][], total: number): ChatResult["cart"] => ({
  version: 3, restaurant_id: "R970", eta: 30, limit_inr: null, blocked: [], total,
  items: items.map(([name, quantity, price], i) => ({ dish_id: `D97${i.toString().padStart(2, "0")}`, name, quantity, unit_price: price, subtotal: price * quantity })),
});

describe("P07.9 spoken numbers", () => {
  it("writes whole rupee amounts and quantities in Hindi words", () => {
    const cases: [number, string][] = [[0, "शून्य"], [2, "दो"], [44, "चवालीस"], [99, "निन्यानवे"], [100, "एक सौ"], [120, "एक सौ बीस"],
      [544, "पाँच सौ चवालीस"], [1_000, "एक हज़ार"], [2_350, "दो हज़ार तीन सौ पचास"], [100_000, "एक लाख"], [125_544, "एक लाख पच्चीस हज़ार पाँच सौ चवालीस"]];
    for (const [value, words] of cases) expect(hindiNumber(value)).toBe(words);
  });
});

describe("P07.9 speech summary", () => {
  it("reads the cart from verified facts in English and in Hinglish with Devanagari", () => {
    const turn = { assistant_text: "I added 2 Masala Dosa.", result: { ...empty, cart: cart([["Masala Dosa", 2, 272]], 544) } };
    expect(speechSummary(turn, "en")).toEqual({ locale: "en", display: "Your cart has 2 Masala Dosa. Total ₹544.", speech: "Your cart has 2 Masala Dosa. Total 544 rupees." });
    expect(speechSummary(turn, "hi")).toEqual({ locale: "hi", display: "Cart mein 2 Masala Dosa hain. Total ₹544.", speech: "Cart में दो Masala Dosa हैं। कुल पाँच सौ चवालीस रुपये।" });
  });

  it("bounds long carts and option lists", () => {
    const many = { assistant_text: null, result: { ...empty, cart: cart([["A", 1, 10], ["B", 2, 20], ["C", 3, 30], ["D", 4, 40], ["E", 1, 50]], 1) } };
    expect(speechSummary(many, "en")!.speech).toBe("Your cart has 1 A, 2 B, 3 C and 2 more dishes. Total 1 rupee.");
    expect(speechSummary(many, "hi")!.speech).toContain("दो और dish");
    const offer = (name: string, price: number) => ({ best: { name, price }, restaurant: { name: "Shop" } }) as unknown as ChatResult["offers"][number];
    const offers = { assistant_text: "Here are dosas.", result: { ...empty, offers: [offer("X", 120), offer("Y", 99), offer("Z", 150), offer("W", 80)] } };
    expect(speechSummary(offers, "en")!.speech).toBe("I found 4 options. First, X from Shop for 120 rupees. Second, Y from Shop for 99 rupees. Third, Z from Shop for 150 rupees.");
    expect(speechSummary(offers, "hi")!.speech).toBe("चार options मिले। पहला: X, Shop से, एक सौ बीस रुपये। दूसरा: Y, Shop से, निन्यानवे रुपये। तीसरा: Z, Shop से, एक सौ पचास रुपये।");
  });

  it("never reads the review in full, and keeps order outcomes short", () => {
    const review = speechSummary({ assistant_text: "Here is your order review for ₹544. Deliver to 12 MG Road.", result: { ...empty, review_id: room } }, "en")!;
    expect(review.speech).not.toMatch(/544|MG Road/);
    const order = { order_id: room, status: "PLACED", total: 544, placed_at: "", eta: 30, cancellable: true, items: [] } as ChatResult["order"];
    expect(speechSummary({ assistant_text: "", result: { ...empty, order } }, "hi")!.speech).toBe("आपका order place हो गया। कुल पाँच सौ चवालीस रुपये।");
    expect(speechSummary({ assistant_text: "", result: { ...empty, order: { ...order!, status: "CANCELLED" } } }, "en")!.speech).toBe("Your order is cancelled.");
  });

  it("falls back to the first displayed sentence but never to contact details", () => {
    expect(speechSummary({ assistant_text: "Which one would you like? The first or second.", result: empty }, "en")!.speech).toBe("Which one would you like?");
    expect(speechSummary({ assistant_text: "Call 9876543210 for help.", result: empty }, "en")).toBeNull();
    expect(speechSummary({ assistant_text: null, result: empty }, "en")).toBeNull();
  });
});

describe("P07.9 voice draft reference", () => {
  beforeEach(() => vi.stubEnv("PREVIEW_KEY", randomBytes(32).toString("base64")));
  afterEach(() => vi.unstubAllEnvs());

  it("is bound to owner, session and thread, expires, and cannot be altered", () => {
    const now = Date.now();
    const token = issueVoiceDraft(owner, room, "sarvam", now);
    expect(verifyVoiceDraft(token, owner, room, now + 1_000)).toMatchObject({ src: "sarvam" });
    expect(verifyVoiceDraft(token, { ...owner, sessionId: "session-b" }, room, now)).toBeNull();
    expect(verifyVoiceDraft(token, { ...owner, ownerId: "00000000-0000-4000-8000-000000000000" }, room, now)).toBeNull();
    expect(verifyVoiceDraft(token, owner, "00000000-0000-4000-8000-000000000001", now)).toBeNull();
    expect(verifyVoiceDraft(token, owner, room, now + 31 * 60_000)).toBeNull();
    const [body, mac] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), o: "someone-else" })).toString("base64url");
    expect(verifyVoiceDraft(`${forged}.${mac}`, owner, room, now)).toBeNull();
    expect(verifyVoiceDraft(token + ".x", owner, room, now)).toBeNull();
  });
});

describe("P07.9 clip checks", () => {
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(200)]);
  function wav(seconds: number) {
    const rate = 16_000;
    const data = Math.round(seconds * rate * 2);
    const b = Buffer.alloc(44 + data);
    b.write("RIFF", 0, "latin1"); b.writeUInt32LE(36 + data, 4); b.write("WAVEfmt ", 8, "latin1"); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32);
    b.writeUInt16LE(16, 34); b.write("data", 36, "latin1"); b.writeUInt32LE(data, 40);
    return b;
  }

  it("accepts a supported container that matches its declared type", async () => {
    expect(await checkClip(await silentClip("webm", 4), "audio/webm;codecs=opus", 4_000)).toEqual({ format: "audio/webm", milliseconds: 4_000 });
    expect(await checkClip(wav(3), "audio/x-wav", 1)).toEqual({ format: "audio/wav", milliseconds: 3_000 });
  });

  it.each(["webm", "ogg", "mp4"] as const)("measures %s before trusting recorder time", async type => {
    const mime = "audio/" + type;
    expect((await checkClip(await silentClip(type, 2), mime, 100)).milliseconds).toBe(2_000);
    await expect(checkClip(await silentClip(type, 25), mime, 100)).rejects.toMatchObject({ code: "CLIP_TOO_LONG" });
  });

  it("rejects mismatched, unknown, oversized and over-long clips", async () => {
    await expect(checkClip(webm, "audio/ogg", 4_000)).rejects.toThrow(expect.objectContaining({ code: "UNSUPPORTED_AUDIO" }));
    await expect(checkClip(webm, "video/webm", 4_000)).rejects.toThrow(expect.objectContaining({ code: "UNSUPPORTED_AUDIO" }));
    await expect(checkClip(Buffer.concat([webm, Buffer.alloc(2 * 1024 * 1024)]), "audio/webm", 4_000)).rejects.toThrow(expect.objectContaining({ code: "CLIP_TOO_LARGE" }));
    await expect(checkClip(webm, "audio/webm", 25_000)).rejects.toThrow(expect.objectContaining({ code: "CLIP_TOO_LONG" }));
    await expect(checkClip(webm, "audio/webm", Number.NaN)).rejects.toThrow(expect.objectContaining({ code: "CLIP_TOO_LONG" }));
    await expect(checkClip(webm, "audio/webm", 1_000)).rejects.toMatchObject({ code: "UNSUPPORTED_AUDIO" });
    await expect(checkClip(wav(3).subarray(0, 44), "audio/wav", 1_000)).rejects.toMatchObject({ code: "UNSUPPORTED_AUDIO" });
    // A WAV header's own length wins over a smaller declared duration.
    await expect(checkClip(wav(25), "audio/wav", 1_000)).rejects.toThrow(expect.objectContaining({ code: "CLIP_TOO_LONG" }));
  });
});
