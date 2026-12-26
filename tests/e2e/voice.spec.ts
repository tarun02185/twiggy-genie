import { silentClip } from "../audio";
import { randomUUID } from "node:crypto";
import { expect as playwrightExpect, test, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { createDatabase } from "../../src/db/client";
import { dishes, orders, profiles, restaurants, user } from "../../src/db/schema";
import { testDatabaseUrl } from "../integration/database";
import { openGenie } from "./welcome";

// P07.9 browser journeys. The microphone is a page-level stand-in that records a valid WebM
// header followed by the words to "say"; the server uses the local speech fixture
// (VOICE_PROVIDER=fixture). Real Sarvam speech is checked in tests/integration/conversation/live-voice.test.ts.
const on = (value?: string) => /^(?:1|true|on|yes)$/i.test(value?.trim() ?? "");
const voiceOn = on(process.env.ENABLE_VOICE);
const shopId = "R985";
const shop = "Vaani Kitchen";
const dosa = { id: "D9851", name: "Vaani Dosa", price: 100 };
const thali = { id: "D9852", name: "Vaani Thali", price: 1_100 };
const emails: string[] = [];
const expect = playwrightExpect.configure({ timeout: 20_000 });

async function register(page: Page, origin: string) {
  const email = `voice-${randomUUID()}@example.com`;
  const headers = { Origin: origin };
  expect((await page.request.post("/api/auth/sign-up/email", { headers, data: { name: "Voice Browser", email, password: randomUUID() } })).status()).toBe(200);
  emails.push(email);
  expect((await page.request.put("/api/profile", {
    headers, data: { city: "Pune", address: "Voice Test Road", diet: "veg", allergens: [], budget: 3_000 },
  })).status()).toBe(200);
  return email;
}

async function withDb<T>(run: (db: ReturnType<typeof createDatabase>["db"]) => Promise<T>) {
  const { db, pool } = createDatabase(testDatabaseUrl!);
  try { return await run(db); } finally { await pool.end(); }
}

async function fakeMicrophone(page: Page) {
  await page.addInitScript((recording) => {
    const voice = { text: "", deny: false, opened: 0 };
    (window as unknown as { voice: typeof voice }).voice = voice;
    navigator.mediaDevices.getUserMedia = async () => {
      voice.opened++;
      if (voice.deny) throw new DOMException("Permission denied", "NotAllowedError");
      return new MediaStream();
    };
    class FakeRecorder {
      mimeType = "audio/webm";
      state: "inactive" | "recording" = "inactive";
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      static isTypeSupported(type: string) { return type.startsWith("audio/webm"); }
      start() { this.state = "recording"; }
      stop() {
        if (this.state === "inactive") return;
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob([new Uint8Array(recording), "TGVOICE:" + voice.text], { type: "audio/webm" }) });
        setTimeout(() => this.onstop?.(), 0);
      }
    }
    (window as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder;
  }, Array.from(await silentClip("webm", 1)));
}

const say = (page: Page, words: string) => page.evaluate((text) => { (window as unknown as { voice: { text: string } }).voice.text = text; }, words);
const composer = (page: Page) => page.getByRole("textbox", { name: "Message Genie" });

async function speak(page: Page, words: string) {
  await say(page, words);
  const transcribed = page.waitForResponse((r) => r.url().endsWith("/api/voice/transcribe"));
  await page.getByRole("button", { name: "Record a voice message" }).click();
  await expect(page.getByText(/^Listening… \d+s \/ 20s$/)).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  return transcribed;
}

async function sendDraft(page: Page) {
  const chat = page.waitForRequest((r) => r.url().endsWith("/api/chat") && r.method() === "POST");
  const done = page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const request = await chat;
  expect(await (await done).text()).toContain("event: done");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  return request.postDataJSON() as { text: string; voice_draft?: string; review_id?: string; stage_nonce?: string };
}

async function addToCart(page: Page, origin: string, dishId: string, quantity: number) {
  const headers = { Origin: origin };
  const roomId = new URL(page.url()).pathname.split("/").at(-1)!;
  const view = await (await page.request.post("/api/cart/action", { headers, data: { conversation_id: roomId, client_id: randomUUID(), action: "view", args: {} } })).json();
  const added = await page.request.post("/api/cart/action", { headers,
    data: { conversation_id: roomId, client_id: randomUUID(), action: "add", args: { dish_id: dishId, quantity, expected_version: view.data.version } } });
  expect(added.status()).toBe(200);
}

test.describe("P07.9 voice input and output", () => {
  test.skip(!testDatabaseUrl || process.env.TWIGGY_LIVE_BROWSER === "1", "Voice journeys use the isolated database and the speech fixture.");
  test.setTimeout(120_000);

  test.beforeAll(() => withDb(async (db) => {
    await db.insert(restaurants).values({ id: shopId, name: shop, city: "Pune", cuisine: "South Indian", description: "",
      lat: 18.52, lng: 73.85, rating: 5, isOpen: true, openHours: "", priceBand: 1 }).onConflictDoNothing();
    await db.insert(dishes).values([dosa, thali].map((item) => ({ id: item.id, name: item.name, restaurantId: shopId, vegType: "veg" as const,
      jainFriendly: false, pricePaise: item.price * 100, spiceLevel: 0, allergens: [], prepMinutes: 1, rating: 5 }))).onConflictDoNothing();
  }));

  test.afterAll(() => withDb(async (db) => {
    for (const email of emails) {
      const [owner] = await db.select({ id: profiles.id }).from(profiles).innerJoin(user, eq(profiles.authUserId, user.id)).where(eq(user.email, email));
      if (owner) await db.delete(orders).where(eq(orders.ownerId, owner.id));
      await db.delete(user).where(eq(user.email, email));
    }
    await db.delete(dishes).where(eq(dishes.restaurantId, shopId));
    await db.delete(restaurants).where(eq(restaurants.id, shopId));
  }));

  test("with voice off there is no microphone, playback or speech request", async ({ page, baseURL }) => {
    test.skip(voiceOn, "Checks the default, voice-disabled experience.");
    await fakeMicrophone(page);
    const calls: string[] = [];
    page.on("request", (request) => { if (request.url().includes("/api/voice/")) calls.push(request.url()); });
    await register(page, baseURL!);
    await openGenie(page);
    await composer(page).fill("Show dosa options");
    await sendDraft(page);
    await expect(page.getByRole("button", { name: "Record a voice message" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Listen to this reply" })).toHaveCount(0);
    expect(calls).toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { voice: { opened: number } }).voice.opened)).toBe(0);
  });

  test.describe("with voice on", () => {
    test.skip(!voiceOn, "Run with ENABLE_VOICE=1.");

    test("a spoken draft is editable and only the corrected text is sent on Send", async ({ page, baseURL }) => {
      await page.setViewportSize({ width: 360, height: 800 });
      await fakeMicrophone(page);
      const chats: string[] = [];
      page.on("request", (request) => { if (request.url().endsWith("/api/chat") && request.method() === "POST") chats.push(request.url()); });
      await register(page, baseURL!);
      await openGenie(page);
      const before = chats.length;
      await expect(page.getByText("Voice recordings are sent to Sarvam", { exact: false })).toBeVisible();
      expect((await speak(page, "Show dosa within 3000")).status()).toBe(200);
      await expect(composer(page)).toHaveValue("Show dosa within 3000");
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeInViewport({ ratio: 1 });
      expect((await composer(page).boundingBox())!.width).toBeGreaterThan(130);
      await expect(page.getByText("Check the text, then press Send.")).toBeVisible();
      expect(chats.length).toBe(before);
      await composer(page).fill("Show dosa within 300");
      const sent = await sendDraft(page);
      expect(sent).toMatchObject({ text: "Show dosa within 300", voice_draft: expect.any(String) });
      await expect(page.getByText(/^Up to ₹300 · this chat/)).toBeVisible();
      await expect(composer(page)).toHaveValue("");
    });

    test("denied microphone, discard and provider failure keep the typed draft and chat usable", async ({ page, baseURL }) => {
      await fakeMicrophone(page);
      const transcriptions: string[] = [];
      page.on("request", (request) => { if (request.url().endsWith("/api/voice/transcribe")) transcriptions.push(request.url()); });
      await register(page, baseURL!);
      await openGenie(page);
      await composer(page).fill("Paneer please");
      await page.evaluate(() => { (window as unknown as { voice: { deny: boolean } }).voice.deny = true; });
      await page.getByRole("button", { name: "Record a voice message" }).click();
      await expect(page.getByText("Microphone access is off. You can keep typing.")).toBeVisible();
      await expect(composer(page)).toHaveValue("Paneer please");
      await page.evaluate(() => { (window as unknown as { voice: { deny: boolean } }).voice.deny = false; });
      await say(page, "ignored words");
      await page.setViewportSize({ width: 360, height: 800 });
      await page.getByRole("button", { name: "Record a voice message" }).click();
      await expect(page.getByRole("button", { name: "Discard" })).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeInViewport({ ratio: 1 });
      await page.getByRole("button", { name: "Discard" }).click();
      await page.waitForTimeout(500);
      expect(transcriptions).toEqual([]);
      expect((await speak(page, "!402")).status()).toBe(503);
      await expect(page.getByText("Voice is unavailable right now. Type your message instead.")).toBeVisible();
      await expect(composer(page)).toHaveValue("Paneer please");
      await expect(page.getByRole("button", { name: "Try browser speech" })).toBeVisible();
      expect((await speak(page, "and dosa")).status()).toBe(200);
      await expect(composer(page)).toHaveValue("Paneer please and dosa");
      await expect(page.getByText("Added what you said after your text. Check it, then press Send.")).toBeVisible();
      await composer(page).fill("Show dosa options");
      await sendDraft(page);
      await expect(page.getByRole("list", { name: "Matching dishes" }).last()).toBeVisible();
    });

    test("recorder failure releases the mic and browser speech retains provenance across edits and retries", async ({ page, baseURL }) => {
      await fakeMicrophone(page);
      await register(page, baseURL!);
      await openGenie(page);
      await composer(page).fill("Show dosa options");
      await sendDraft(page);
      await addToCart(page, baseURL!, dosa.id, 1);
      await page.reload();
      await page.getByRole("button", { name: "Review order", exact: true }).click();
      await expect(page.getByRole("button", { name: "Approve ₹100", exact: true })).toBeVisible();
      await composer(page).fill("Typed");
      await page.evaluate(() => {
        navigator.mediaDevices.getUserMedia = async () => ({
          getTracks: () => [{ stop: () => document.body.dataset.released = "yes" }],
        } as unknown as MediaStream);
        MediaRecorder.prototype.start = () => { throw new Error("recorder failed"); };
        Object.assign(window, { SpeechRecognition: class {
          onresult?: (event: unknown) => void;
          start() { this.onresult?.({ results: [[{ transcript: "one" }]] }); }
          abort() {}
        } });
      });
      await page.getByRole("button", { name: "Record a voice message" }).click();
      await expect(page.getByText("Recording failed. You can keep typing.")).toBeVisible();
      await expect(page.locator("body")).toHaveAttribute("data-released", "yes");
      await page.getByRole("button", { name: "Try browser speech" }).click();
      await expect(composer(page)).toHaveValue("Typed one");
      await composer(page).fill("");
      await composer(page).fill("yes");
      await page.route("**/api/chat", route => route.fulfill({ status: 422, json: { error: {
        code: "VOICE_DRAFT_EXPIRED", message: "Expired recording",
      } } }), { times: 1 });
      const rejected = page.waitForRequest(r => r.url().endsWith("/api/chat"));
      await page.getByRole("button", { name: "Send", exact: true }).click();
      const original = (await rejected).postDataJSON();
      expect(original.voice_draft).toBeTruthy();
      await expect(page.getByText("Expired recording")).toBeVisible();
      const retry = await sendDraft(page);
      expect(retry).toMatchObject({ voice_draft: original.voice_draft, client_id: original.client_id });
      expect(retry.stage_nonce).toBeUndefined();
      await expect(page.getByText(/^I can't confirm anything from a voice message/).last()).toBeVisible();
    });

    test("Listen reads a summary on request only, and Stop works", async ({ page, baseURL }) => {
      await fakeMicrophone(page);
      const speech: string[] = [];
      page.on("request", (request) => { if (request.url().endsWith("/api/voice/speak")) speech.push(request.url()); });
      await register(page, baseURL!);
      await openGenie(page);
      await composer(page).fill("Show dosa options");
      await sendDraft(page);
      await page.reload();
      await expect(page.getByRole("button", { name: "Listen to this reply" }).last()).toBeVisible();
      expect(speech).toEqual([]);
      const spoken = page.waitForResponse((r) => r.url().endsWith("/api/voice/speak"));
      await page.getByRole("button", { name: "Listen to this reply" }).last().click();
      expect((await spoken).status()).toBe(200);
      await expect(page.getByTestId("speech-caption").last()).toHaveText(/^I found \d+ options?\. First, /);
      const stop = page.getByRole("button", { name: "Stop reading this reply" });
      if (await stop.count()) await stop.click();
      await expect(page.getByRole("button", { name: "Listen to this reply" }).last()).toBeVisible();
      expect(speech).toHaveLength(1);
      const held = Promise.withResolvers<void>();
      await page.route("**/api/voice/speak", async route => {
        await held.promise;
        await route.continue();
      });
      const requested = page.waitForRequest("**/api/voice/speak");
      await page.getByRole("button", { name: "Listen to this reply" }).last().click();
      await requested;
      try {
        await page.getByRole("button", { name: "Record a voice message" }).click();
        await expect(page.getByRole("group", { name: "Voice recording" })).toBeVisible();
        await expect(stop).toHaveCount(0, { timeout: 2000 });
      } finally { held.resolve(); }
      await page.getByRole("button", { name: "Discard" }).click();
    });

    test("spoken approval never approves; the visible buttons confirm both stages above ₹2,000", async ({ page, baseURL }) => {
      await fakeMicrophone(page);
      const email = await register(page, baseURL!);
      await openGenie(page);
      await composer(page).fill("Show dosa options");
      await sendDraft(page);
      await addToCart(page, baseURL!, thali.id, 2);
      await page.reload();
      await page.getByRole("button", { name: "Review order", exact: true }).click();
      const review = page.getByRole("region", { name: "Order review" });
      await expect(review.getByRole("button", { name: "Approve ₹2,200", exact: true })).toBeVisible();
      const ownerId = await withDb(async (db) => (await db.select({ id: profiles.id }).from(profiles).innerJoin(user, eq(profiles.authUserId, user.id)).where(eq(user.email, email)))[0].id);
      const count = () => withDb((db) => db.$count(orders, eq(orders.ownerId, ownerId)));
      for (const words of ["yes", "haan, confirm"]) {
        await speak(page, words);
        await expect(composer(page)).toHaveValue(words);
        const sent = await sendDraft(page);
        expect(sent.voice_draft).toBeTruthy();
        expect(sent.review_id).toBeUndefined();
        expect(sent.stage_nonce).toBeUndefined();
        await expect(page.getByText(/^I can't confirm anything from a voice message/).last()).toBeVisible();
        expect(await count()).toBe(0);
      }
      await review.getByRole("button", { name: "Approve ₹2,200", exact: true }).click();
      await expect(review.getByText(/^Approval 2 of 2 · ₹/)).toBeVisible();
      expect(await count()).toBe(0);
      await review.getByRole("button", { name: /^Confirm again ₹/ }).click();
      await expect(review.getByText("Order placed.", { exact: false })).toBeVisible();
      expect(await count()).toBe(1);
    });

    test("integrated: a Hinglish voice draft, explicit checkout and a live receipt", async ({ page, baseURL }) => {
      test.skip(!on(process.env.ENABLE_HINGLISH) || !on(process.env.ENABLE_TRACKING_STREAM), "Needs Hinglish and live tracking on.");
      await fakeMicrophone(page);
      await register(page, baseURL!);
      await openGenie(page);
      expect((await speak(page, "Do vaani dosa mangwa do, moongfali nahi")).status()).toBe(200);
      await expect(composer(page)).toHaveValue("Do vaani dosa mangwa do, moongfali nahi");
      const sent = await sendDraft(page);
      expect(sent.voice_draft).toBeTruthy();
      await expect(page.getByRole("list", { name: "Order items" }).getByText(`2 × ${dosa.name}`)).toBeVisible();
      await expect(page.getByRole("region", { name: "Order review" }).getByText(`2 × ${dosa.name}`)).toBeVisible();
      await expect(page.getByText(/^No peanuts · this chat/)).toBeVisible();
      const review = page.getByRole("region", { name: "Order review" });
      await review.getByRole("button", { name: "Approve ₹200", exact: true }).click();
      const receipt = page.getByRole("region", { name: "Order receipt" });
      await expect(receipt.getByRole("status").filter({ hasText: /^Placed$/ })).toBeVisible();
      await expect(receipt.getByTestId("order-verified")).toContainText("live");
    });
  });
});
