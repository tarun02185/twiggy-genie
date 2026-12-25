import { silentClip } from "../../audio";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDatabase } from "../../../src/db/client";
import { testDatabaseUrl } from "../database";
import { resetSignupWindow } from "../recommend/support";
import { scenarioServer } from "./http";

// P07.9 over real HTTP: browser session, voice routes, chat route, official MCP client and
// server, PostgreSQL. Speech is the local fixture (VOICE_PROVIDER=fixture, test only): a
// valid WebM header followed by the words, so these checks spend no Sarvam credits.
let recording: Uint8Array<ArrayBuffer>;
const clip = (words: string, type = "audio/webm") => new Blob([recording, "TGVOICE:" + words], { type });
const clearVoiceWindows = () => getDatabase().execute(sql`delete from rate_windows where bucket like 'voice%'`);

describe.skipIf(!testDatabaseUrl)("P07.9 voice drafts, playback and checkout protection", { timeout: 120_000 }, () => {
  let http: Awaited<ReturnType<typeof scenarioServer>>;
  let seeded = false;
  beforeAll(async () => {
    recording = new Uint8Array(await silentClip("webm", 1));
    http = await scenarioServer();
    seeded = Boolean(await getDatabase().query.dishes.findFirst({ where: (d, { eq }) => eq(d.id, "D0001") }));
  });
  beforeEach(async () => {
    await resetSignupWindow();
    await clearVoiceWindows();
    vi.stubEnv("ENABLE_VOICE", "1");
    vi.stubEnv("VOICE_PROVIDER", "fixture");
    vi.stubEnv("VOICE_DAILY_CAP", "");
    vi.stubEnv("ENABLE_HINGLISH", "1");
    vi.stubEnv("ENABLE_MEMORY", "");
    vi.stubEnv("ENABLE_TIME_HINTS", "");
    vi.stubEnv("LLM_FALLBACK_PROVIDER", "");
  });
  afterAll(async () => {
    await clearVoiceWindows();
    await resetSignupWindow();
    await http?.close();
  });

  async function customer() {
    const owner = await http.web({ city: "Bengaluru", diet: "veg", allergens: [] });
    const headers = { Origin: http.origin, Cookie: owner.cookie };
    const transcribe = async (body: Blob, duration = 3_000, room = owner.id) => {
      const form = new FormData();
      form.append("conversation_id", room);
      form.append("duration_ms", String(duration));
      form.append("audio", body, "clip");
      const response = await fetch(http.origin + "/api/voice/transcribe", { method: "POST", headers, body: form });
      return { status: response.status, body: await response.json() as { data?: { text: string; draft: string }; error?: { code: string } } };
    };
    const speak = async (turnId: string, room = owner.id) => {
      const response = await fetch(http.origin + "/api/voice/speak", { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: room, turn_id: turnId }) });
      return { status: response.status, body: await response.json() as { data?: { display: string; audio: string; mime: string }; error?: { code: string } } };
    };
    /** A raw chat post, for requests the route must refuse before any turn starts. */
    const chat = async (text: string, extra: object) => {
      const { revision } = await owner.read();
      const response = await fetch(http.origin + "/api/chat", { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: owner.id, client_id: randomUUID(), revision, text, ...extra }) });
      return { status: response.status, body: await response.text() };
    };
    return { ...owner, transcribe, speak, chat };
  }

  it("turns speech into an editable draft without starting a chat turn", async () => {
    const me = await customer();
    const draft = await me.transcribe(clip("Do dosa mangwa do, moongfali nahi"));
    expect(draft.status).toBe(200);
    expect(draft.body.data).toMatchObject({ text: "Do dosa mangwa do, moongfali nahi", draft: expect.any(String) });
    const detail = await me.read();
    expect(detail.turns).toHaveLength(0);
    expect(detail.revision).toBe(0);
  });

  it("keeps quantity two and the peanut exclusion from a Hinglish voice draft, and records voice provenance", async ({ skip }) => {
    if (!seeded) skip();
    const me = await customer();
    const { data } = (await me.transcribe(clip("Do dosa mangwa do, moongfali nahi"))).body;
    const asked = await me.send(data!.text, { voice_draft: data!.draft });
    expect(asked.state.hard.avoid).toContain("peanut");
    expect(asked.state.pending).toMatchObject({ kind: "clarify", quantity: 2 });
    expect(asked.last.assistant_text?.match(/\?/g)).toHaveLength(1);
    expect((await me.cart("view")).data?.items).toEqual([]);
    const choice = (await me.transcribe(clip("the second one"))).body.data!;
    const first = await me.send(choice.text, { voice_draft: choice.draft });
    expect(first.state.hard.avoid).toContain("peanut");
    expect(first.last.result?.cart?.items[0]?.dish_id).toBe(asked.state.choices[1]);
    const line = first.last.result?.cart?.items[0];
    expect(line?.quantity).toBe(2);
    const [dish] = (await getDatabase().execute<{ allergens: string[] }>(sql`select allergens from dishes where id = ${line!.dish_id}`)).rows;
    expect(dish.allergens).not.toContain("peanut");
    const basket = await me.cart("view");
    expect(basket.data?.items).toEqual([expect.objectContaining({ dish_id: line!.dish_id, quantity: 2 })]);
    expect(first.state.reviewId).toBeTruthy();
    expect(first.last.assistant_text).toMatch(/Here is your order review for ₹[\d,]+\. Nothing is placed until you approve it\./);
    expect(first.last.result?.order).toBeUndefined();
    const rows = await getDatabase().execute<{ input: string | null }>(sql`select usage->>'input' as input from turns where conversation_id = ${me.id} order by created_at`);
    expect(rows.rows.map((row) => row.input)).toEqual(rows.rows.map(() => "voice"));
  });

  it("processes only the customer's corrected amount", async ({ skip }) => {
    if (!seeded) skip();
    const me = await customer();
    const heard = await me.transcribe(clip("Show dosa within 3000"));
    expect(heard.body.data?.text).toBe("Show dosa within 3000");
    const sent = await me.send("Show dosa within 300", { voice_draft: heard.body.data!.draft });
    expect(sent.state.hard.max_total).toBe(300);
    expect(sent.last.user_text).toBe("Show dosa within 300");
  });

  it("never approves or places from voice: spoken yes, edited text, repeated Send and injected review fields", async ({ skip }) => {
    if (!seeded) skip();
    const me = await customer();
    const draft = async (words: string) => (await me.transcribe(clip(words))).body.data!.draft;
    const list = await me.send("Show dosa options");
    const dish = list.last.result!.offers[0].best;
    await me.cart("add", { dish_id: dish.dish_id, quantity: 1, expected_version: (await me.cart("view")).data!.version });
    const review = await me.send("Review my order");
    const reviewId = review.state.reviewId;
    expect(reviewId).toBeTruthy();
    for (const words of ["yes", "haan", "confirm", "Yes, place my order"]) {
      const spoken = await me.send(words, { voice_draft: await draft(words) });
      expect(spoken.last.assistant_text).toMatch(/^I can't confirm anything from a voice message|^Voice message se main kuch confirm nahi karta/);
      expect(spoken.last.result?.order).toBeUndefined();
      expect(spoken.state.reviewId).toBe(reviewId);
    }
    // The draft reference survives editing: "yes" typed over a spoken draft is still voice.
    const edited = await me.send("yes please", { voice_draft: await draft("um yes") });
    expect(edited.last.result?.order).toBeUndefined();
    // Retrying the same Send replays the same turn instead of running it again.
    const token = await draft("yes");
    const { revision } = await me.read();
    const body = JSON.stringify({ conversation_id: me.id, client_id: randomUUID(), revision, text: "yes", voice_draft: token });
    const post = () => fetch(http.origin + "/api/chat", { method: "POST", headers: { Origin: http.origin, Cookie: me.cookie, "Content-Type": "application/json" }, body });
    expect(await (await post()).text()).toContain("event: done");
    expect(await (await post()).text()).toContain("event: done");
    expect((await me.read()).revision).toBe(revision + 1);
    const injected = await me.chat("yes", { voice_draft: token, review_id: reviewId, stage_nonce: "tg_stage_injected" });
    expect(injected.status).toBe(422);
    expect(injected.body).toContain("VOICE_APPROVAL_REFUSED");
    const withButton = await me.chat("yes", { voice_draft: token, selection: { kind: "action", ref: "approve" } });
    expect(withButton.status).toBe(422);
    const orders = await getDatabase().execute<{ count: number }>(sql`select count(*)::int as count from orders o join conversations c on c.owner_id = o.owner_id where c.id = ${me.id}`);
    expect(orders.rows[0].count).toBe(0);
  });

  it("binds a draft to its owner, session and thread", async () => {
    const me = await customer();
    const other = await customer();
    const theirs = (await other.transcribe(clip("show dosa"))).body.data!.draft;
    const foreign = await me.chat("show dosa", { voice_draft: theirs });
    expect(foreign.status).toBe(422);
    expect(foreign.body).toContain("VOICE_DRAFT_EXPIRED");
    expect((await me.transcribe(clip("show dosa"), 3_000, other.id)).status).toBe(404);
    expect((await me.chat("show dosa", { voice_draft: "x".repeat(40) })).status).toBe(422);
  });

  it("reads only the owner's completed replies, from server-built facts", async ({ skip }) => {
    if (!seeded) skip();
    const me = await customer();
    const other = await customer();
    const reply = await me.send("Show dosa options");
    const spoken = await me.speak(reply.last.id);
    expect(spoken.status).toBe(200);
    expect(spoken.body.data?.display).toMatch(/^I found \d+ options?\. First, /);
    expect(spoken.body.data?.mime).toBe("audio/wav");
    expect(Buffer.from(spoken.body.data!.audio, "base64").subarray(0, 4).toString()).toBe("RIFF");
    expect((await other.speak(reply.last.id)).status).toBe(404);
    expect((await other.speak(reply.last.id, other.id)).status).toBe(404);
    expect((await me.speak(randomUUID())).status).toBe(404);
  });

  it("fails gracefully on bad clips, silence, provider quota and throttling", async () => {
    const me = await customer();
    expect((await me.transcribe(new Blob(["not audio"], { type: "audio/webm" }))).body.error?.code).toBe("UNSUPPORTED_AUDIO");
    expect((await me.transcribe(clip("hello"), 25_000)).body.error?.code).toBe("CLIP_TOO_LONG");
    expect((await me.transcribe(clip(""))).body.error?.code).toBe("EMPTY_TRANSCRIPT");
    const quota = await me.transcribe(clip("!402"));
    expect([quota.status, quota.body.error?.code]).toEqual([503, "VOICE_QUOTA"]);
    const busy = await me.transcribe(clip("!429"));
    expect([busy.status, busy.body.error?.code]).toEqual([429, "VOICE_BUSY"]);
    expect((await me.read()).turns).toHaveLength(0);
  });

  it("reserves daily capacity only for provider attempts across both speech routes", async () => {
    vi.stubEnv("VOICE_DAILY_CAP", "1");
    const me = await customer();
    const other = await customer();
    const reply = await me.send("Make it two");
    expect((await me.transcribe(new Blob(["bad"], { type: "audio/webm" }))).status).toBe(415);
    expect((await other.speak(reply.last.id, me.id)).status).toBe(404);
    expect((await me.speak(randomUUID())).status).toBe(404);
    expect((await me.speak(reply.last.id)).status).toBe(200);
    const capped = await other.transcribe(clip("show dosa"));
    expect([capped.status, capped.body.error?.code]).toEqual([503, "VOICE_QUOTA"]);
  });

  it("rate-limits each owner and enforces the shared daily cap", async () => {
    const me = await customer();
    const statuses: number[] = [];
    for (let i = 0; i < 9; i++) statuses.push((await me.transcribe(clip("show dosa"))).status);
    expect(statuses.slice(0, 8).every((status) => status === 200)).toBe(true);
    expect(statuses[8]).toBe(429);
    await clearVoiceWindows();
    vi.stubEnv("VOICE_DAILY_CAP", "1");
    const other = await customer();
    expect((await other.transcribe(clip("show dosa"))).status).toBe(200);
    const capped = await other.transcribe(clip("show dosa"));
    expect([capped.status, capped.body.error?.code]).toEqual([503, "VOICE_QUOTA"]);
  });

  it("is absent when voice is disabled", async () => {
    vi.stubEnv("ENABLE_VOICE", "");
    const me = await customer();
    expect((await me.transcribe(clip("show dosa"))).status).toBe(404);
    expect((await me.speak(randomUUID())).status).toBe(404);
    const chat = await me.chat("show dosa", { voice_draft: "x".repeat(40) });
    expect([chat.status, chat.body.includes("VOICE_UNAVAILABLE")]).toEqual([422, true]);
  });
});
