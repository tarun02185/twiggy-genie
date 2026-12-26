import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import { createDatabase } from "../../src/db/client";
import { conversations, dishes, orders, profiles, restaurants, turns, user } from "../../src/db/schema";
import { initialState } from "../../src/db/repositories/conversations";
import { testDatabaseUrl } from "../integration/database";
import { cartLine, cartPanel, openCart } from "./cart";
import { openGenie, welcomeOn } from "./welcome";

// Reserved fixture IDs: one Chennai restaurant with fourteen vegetarian dishes
// and one non-vegetarian dish, so lists page, replacements exist and the full
// menu has an unavailable item, without depending on the private dataset.
const shopId = "R983";
const shop = "Browser Carousel Kitchen";
const ids = Array.from({ length: 15 }, (_, index) => `D98${String(30 + index)}`);
const emails: string[] = [];

async function register(page: Page, origin: string) {
  const email = `carousel-${randomUUID()}@example.com`;
  emails.push(email);
  const headers = { Origin: origin };
  expect((await page.request.post("/api/auth/sign-up/email", { headers, data: { name: "Carousel Test", email, password: randomUUID() } })).status()).toBe(200);
  expect((await page.request.put("/api/profile", { headers, data: { city: "Chennai", address: "Carousel Test Road", diet: "veg", allergens: [], budget: null } })).status()).toBe(200);
}

test.describe("grounded carousel, replacement mode and recovery", () => {
  test.skip(!testDatabaseUrl || process.env.TWIGGY_LIVE_BROWSER === "1", "Uses the isolated PostgreSQL fixture.");
  test.setTimeout(150_000);

  test.beforeAll(async () => {
    const { db, pool } = createDatabase(testDatabaseUrl!);
    try {
      await db.insert(restaurants).values({ id: shopId, name: shop, city: "Chennai", cuisine: "South Indian", description: "",
        lat: 13.05, lng: 80.25, rating: 4.9, isOpen: true, openHours: "", priceBand: 1 }).onConflictDoNothing();
      await db.insert(dishes).values(ids.map((id, index) => ({
        id, restaurantId: shopId, name: index === 14 ? "Carousel Chicken Fry" : `Carousel Curry ${String.fromCharCode(65 + index)}`,
        vegType: index === 14 ? "nonveg" as const : "veg" as const, jainFriendly: false, spiceLevel: index % 5, allergens: [],
        pricePaise: (100 + index * 5) * 100, prepMinutes: 10, rating: 4.9 - index * 0.01,
      }))).onConflictDoNothing();
    } finally { await pool.end(); }
  });

  test.afterAll(async () => {
    const { db, pool } = createDatabase(testDatabaseUrl!);
    try {
      for (const email of emails) {
        const [owner] = await db.select({ id: profiles.id }).from(profiles).innerJoin(user, eq(profiles.authUserId, user.id)).where(eq(user.email, email));
        if (owner) await db.delete(orders).where(eq(orders.ownerId, owner.id));
        await db.delete(user).where(eq(user.email, email));
      }
      await db.delete(dishes).where(inArray(dishes.id, ids));
      await db.delete(restaurants).where(eq(restaurants.id, shopId));
    } finally { await pool.end(); }
  });

  test("paging keeps each chat and message once, preserves the reading anchor and protects the next draft", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    const { db, pool } = createDatabase(testDatabaseUrl!);
    const id = randomUUID();
    try {
      const [owner] = await db.select({ id: profiles.id, revision: profiles.revision }).from(profiles)
        .innerJoin(user, eq(user.id, profiles.authUserId)).where(eq(user.email, emails.at(-1)!));
      const state = initialState({ profileRevision: owner.revision, cartVersion: 0 });
      const now = Date.now();
      await db.insert(conversations).values(Array.from({ length: 21 }, (_, i) => ({
        id: i === 0 ? id : randomUUID(), ownerId: owner.id, state, title: `History ${i}`, updatedAt: new Date(now - i * 1000),
      })));
      await db.insert(turns).values(Array.from({ length: 20 }, (_, i) => ({
        ownerId: owner.id, conversationId: id, clientId: randomUUID(), baseRevision: i,
        inputDigest: Buffer.alloc(32), userText: `Request ${i}`, assistantText: `Reply ${i}`, status: "complete" as const,
        createdAt: new Date(now - (20 - i) * 1000), finishedAt: new Date(now),
      })));
    } finally { await pool.end(); }
    await page.goto(`/genie/${id}`);
    const history = page.getByRole("navigation", { name: "Conversations" });
    await expect(history.getByRole("link")).toHaveCount(20);
    await history.getByRole("button", { name: "More chats" }).click();
    await expect(history.getByRole("link", { name: "History 20" })).toBeVisible();
    const input = page.getByLabel("Message Genie");
    const held = Promise.withResolvers<void>();
    await page.route("**/api/chat", async route => { await held.promise; await route.continue(); });
    await input.fill("Show me carousel curry");
    const sending = page.waitForRequest("**/api/chat");
    await input.press("Enter");
    await sending;
    await input.fill("Keep this next draft");
    held.resolve();
    await expect(page.getByRole("article").first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await expect(input).toHaveValue("Keep this next draft");
    await expect(history.getByRole("link")).toHaveCount(21);
    await expect(page.getByText(/^Reply \d+$/)).toHaveCount(20);
    const earlier = page.getByRole("button", { name: "Load earlier messages" });
    await expect(earlier).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("button", { name: "Add to cart" }).first()).toBeEnabled();
    await expect(page.getByText(/^Reply \d+$/)).toHaveCount(19);
    await earlier.scrollIntoViewIfNeeded();
    const first = page.getByText("Reply 1", { exact: true });
    const before = (await first.boundingBox())!.y;
    await earlier.click();
    await expect(page.getByText(/^Reply \d+$/)).toHaveCount(20);
    await expect(earlier).toHaveCount(0);
    expect(Math.abs((await first.boundingBox())!.y - before)).toBeLessThan(3);
  });

  test("double activation starts one chat and a truncated stream reconciles without replay", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    await openGenie(page);
    const held = Promise.withResolvers<void>();
    let creates = 0;
    await page.route("**/api/conversations", async route => {
      if (route.request().method() === "POST" && !route.request().postDataJSON().reuse_empty) {
        creates++;
        await held.promise;
      }
      await route.continue();
    });
    const newChat = page.getByRole("button", { name: "New chat" });
    const created = page.waitForResponse(r => r.url().endsWith("/api/conversations") && r.request().method() === "POST");
    await newChat.dblclick();
    try { await expect(newChat).toBeDisabled(); }
    finally { held.resolve(); }
    const { id } = await (await created).json();
    await expect(page).toHaveURL(`${baseURL}/genie/${id}`);
    if (welcomeOn) await expect(page.getByRole("list", { name: "Matching dishes" })).toBeVisible();
    await expect(newChat).toBeEnabled();
    expect(creates).toBe(1);
    let submissions = 0;
    await page.route("**/api/chat", async route => {
      submissions++;
      const response = await route.fetch();
      const frames = await response.text();
      expect(frames).toContain("event: done");
      const accepted = frames.split(/\r?\n\r?\n/)[0];
      expect(accepted).toContain("event: accepted");
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: accepted + "\n\n" });
    });
    const input = page.getByLabel("Message Genie");
    await input.fill("Show me carousel curry");
    await input.press("Enter");
    const transcript = page.getByRole("region", { name: "Conversation", exact: true });
    await expect(transcript.getByRole("article", { name: /^Option 1: Carousel Curry/ }).last()).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await expect(input).toHaveValue("");
    await page.reload();
    await expect(transcript.getByText("Show me carousel curry", { exact: true })).toHaveCount(1);
    expect(submissions).toBe(1);
  });

  test("short and narrow layouts keep the conversation, draft and keyboard controls usable", async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await register(page, baseURL!);
    await openGenie(page);
    const input = page.getByLabel("Message Genie");
    const skip = page.getByRole("link", { name: "Skip to message" });
    await skip.focus();
    await page.keyboard.press("Enter");
    await expect(input).toBeFocused();
    await input.fill("Show me carousel curry");
    await input.press("Enter");
    await expect(page.getByRole("article").last()).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await expect(input).toBeFocused();
    const draft = "पनीर " + "x".repeat(375);
    await input.fill(draft);
    for (const width of [360, 390, 768, 1024, 1440, 640]) {
      await page.setViewportSize({ width, height: width === 640 ? 400 : 800 });
      await expect(input).toBeFocused();
      await expect(input).toHaveValue(draft);
      const form = input.locator("xpath=ancestor::form");
      expect(await form.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeInViewport({ ratio: 1 });
    }
    await input.fill("");
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.getByRole("button", { name: "Skip to cart" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Your cart" })).toBeFocused();
    await page.setViewportSize({ width: 640, height: 400 });
    const transcript = page.getByRole("region", { name: "Conversation", exact: true });
    expect((await transcript.boundingBox())!.height).toBeGreaterThanOrEqual(200);
    const nav = page.getByRole("button", { name: "Open navigation" });
    await nav.click();
    await page.keyboard.press("Escape");
    await expect(nav).toBeFocused();
    await openCart(page);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /^Cart\b/ })).toBeFocused();
  });

  test("a choice card keeps both servings and a tighter limit immediately blocks review", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    await openGenie(page);
    const send = async (text: string) => {
      await page.getByLabel("Message Genie").fill(text);
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    };
    await send("Order two carousel curry");
    await expect(page.getByText(/^Which option should I add/)).toBeVisible();
    await expect((await openCart(page)).getByText("Your cart is empty.")).toBeVisible();
    const cards = page.getByRole("list", { name: "Matching dishes" }).last();
    const second = cards.getByRole("article").nth(1);
    const name = (await second.getAttribute("aria-label"))!.replace(/^Option 2: /, "");
    await second.getByRole("button", { name: "Add to cart" }).click();
    const review = page.getByRole("region", { name: "Order review" });
    await expect(review.getByText(`2 × ${name}`)).toBeVisible();
    await send("Set my budget to 150");
    await expect(review).toHaveCount(0);
    await expect(page.getByRole("list", { name: "Active restrictions and preferences" })
      .getByRole("listitem").filter({ hasText: /^Up to ₹150 · this chat$/ })).toBeVisible();
    await expect(cartPanel(page).getByText(/^₹\d+ over ₹150$/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Review order", exact: true })).toBeDisabled();
    await expect(cartLine(page, `2 × ${name}`)).toBeVisible();
  });

  test("numbers, pages, swaps and recovers without losing the cart", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    await openGenie(page);
    async function send(text: string) {
      await page.getByLabel("Message Genie").fill(text);
      const response = page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      expect(await (await response).text()).toContain("event: done");
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    }
    const cart = cartPanel(page);

    await send("Show me carousel curry");
    // The search list (after any welcome list), pinned by position so later lists never replace it.
    const lists = page.getByRole("list", { name: "Matching dishes" });
    const first = lists.nth((await lists.count()) - 1);
    await expect(first.getByRole("article", { name: /^Option 1: Carousel Curry/ })).toBeVisible();
    expect(await first.getByRole("listitem").count()).toBeGreaterThan(3);

    // Menu list: 14 of 15 dishes fit, ten shown, more continues the numbering.
    await first.getByRole("button", { name: "View menu" }).first().click();
    await expect(page.getByText(`${shop} has 15 dishes; 14 fit vegetarian.`)).toBeVisible();
    await page.getByRole("button", { name: "Show more options" }).click();
    await expect(page.getByRole("article", { name: /^Option 11: / })).toBeVisible();
    await expect(page.getByRole("article", { name: /^Option 14: / })).toBeVisible();
    const twelfth = (await page.getByRole("article", { name: /^Option 12: / }).getAttribute("aria-label"))!.replace(/^Option 12: /, "");

    await send("add the 12th one");
    await expect(cartLine(page, `1 × ${twelfth}`)).toBeVisible();

    // Swap enters an explicit replacement mode; only the replacement carousel swaps.
    await cart.getByRole("button", { name: "Swap", exact: true }).click();
    await expect(page.getByText(`Replacing 1 × ${twelfth}`, { exact: false })).toBeVisible();
    const replacements = page.getByRole("list", { name: "Replacement options" }).last();
    await expect(replacements.getByRole("button", { name: "Swap to this" }).first()).toBeVisible();
    await expect(first.getByRole("button", { name: "Add to cart" }).first()).toBeVisible();
    const target = (await replacements.getByRole("article").first().getAttribute("aria-label"))!.replace(/^Option 1: /, "");
    await replacements.getByRole("button", { name: "Swap to this" }).first().click();
    await expect(cartLine(page, `1 × ${target}`)).toBeVisible();
    await expect(page.getByText(`Replacing 1 ×`, { exact: false })).toHaveCount(0);

    // Full menu drawer shows counts and why an item is unavailable.
    await page.getByRole("button", { name: "Browse full menu" }).last().click();
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByText("15 dishes · 14 fit vegetarian")).toBeVisible();
    await expect(drawer.getByText("Non-vegetarian")).toBeVisible();
    await drawer.getByRole("button", { name: "Load more dishes" }).click();
    await expect(drawer.getByRole("button", { name: "Add to cart" })).toHaveCount(14);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Browse full menu" }).last()).toBeFocused();

    // Budget recovery: the cart stays at one until the customer raises the limit.
    await send("Keep it under 150");
    await send("make it two");
    await expect(page.getByRole("button", { name: /^Raise budget to ₹\d+ and continue$/ })).toBeVisible();
    await expect(cartLine(page, `1 × ${target}`)).toBeVisible();
    await page.getByRole("button", { name: /^Raise budget to ₹\d+ and continue$/ }).click();
    await expect(cartLine(page, `2 × ${target}`)).toBeVisible();
    await expect(page.getByRole("list", { name: "Active restrictions and preferences" }).getByRole("listitem").filter({ hasText: /^Up to ₹\d+ · raised in chat$/ })).toBeVisible();

    // Selecting conversation text never pulls in the composer or the cart.
    const reply = page.getByText(/^Done — |^Your budget for this order is now/).last();
    const box = (await reply.boundingBox())!;
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 900, box.y + 900, { steps: 8 });
    await page.mouse.up();
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? "");
    expect(selected.length).toBeGreaterThan(0);
    expect(selected).not.toContain("Review order");
    expect(selected).not.toContain("Chat text may be sent");
    // A drag that ends on a dish card keeps its selection and still excludes the cart and composer.
    const card = (await page.getByRole("article").first().boundingBox())!;
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    // Bring the first reply to the top of the thread so the drag starts on screen and ends on its card below.
    const firstReply = page.getByText(/^Here are |^Okay|^Done — /).first();
    await firstReply.evaluate((node) => node.scrollIntoView({ block: "start" }));
    const start = (await firstReply.boundingBox())!;
    await page.mouse.move(start.x + 2, start.y + start.height / 2);
    await page.mouse.down();
    const end = (await page.getByRole("article").first().boundingBox()) ?? card;
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 8 });
    await page.mouse.up();
    const toCard = await page.evaluate(() => window.getSelection()?.toString() ?? "");
    expect(toCard.length).toBeGreaterThan(0);
    expect(toCard).not.toContain("Review order");
    expect(toCard).not.toContain("Chat text may be sent");

    // An ambiguous allergy set aside with Cancel stays visible as a caution, not forgotten.
    await send("I'm allergic to nuts");
    await expect(page.getByText("Do you avoid peanuts, tree nuts, or both?").last()).toBeVisible();
    await send("cancel");
    const chips = page.getByRole("list", { name: "Active restrictions and preferences" });
    await expect(chips.getByText(/^Leaving out peanuts and tree nuts/)).toBeVisible();
    await expect(chips.getByText("· allergy to confirm")).toBeVisible();
    await send("both");
    await expect(chips.getByText("No peanuts")).toBeVisible();
    await expect(chips.getByText(/^Leaving out/)).toHaveCount(0);

    // Mobile: the carousel scrolls inside itself, the page never scrolls sideways.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByRole("list", { name: "Matching dishes" }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  // P07.7: messages have no Copy button; the browser's own selection and Ctrl+C copy exactly
  // what was selected, never the sidebar, cart or composer. Checked through the real clipboard.
  test("copies selected conversation text with native selection on desktop and mobile", async ({ page, baseURL, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL! });
    await register(page, baseURL!);
    await openGenie(page);
    const prompt = "Show me carousel curry";
    await page.getByLabel("Message Genie").fill(prompt);
    const response = page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    expect(await (await response).text()).toContain("event: done");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /copy message/i })).toHaveCount(0);

    const asked = page.getByText(prompt, { exact: true }).last();
    const reply = page.getByText(/^Here are /).last();
    const replyText = (await reply.textContent())!;
    const clipboard = async () => {
      await page.keyboard.press("ControlOrMeta+C");
      return (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n");
    };
    // Screen point of a character offset inside an element's text, for a real mouse drag.
    const point = (target: typeof asked, offset: number) => target.evaluate((element, at) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node && at > node.textContent!.length) { at -= node.textContent!.length; node = walker.nextNode(); }
      const range = document.createRange();
      range.setStart(node!, Math.min(at, node!.textContent!.length));
      const rect = range.getBoundingClientRect();
      return { x: rect.left, y: rect.top + rect.height / 2 };
    }, offset);
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 10 });
      await page.mouse.up();
    };
    const excludes = (text: string) => {
      for (const marker of ["Review order", "Chat text may be sent", "Message Genie", "Tell Genie what"]) expect(text).not.toContain(marker);
    };

    async function check(label: string) {
      // A partial phrase inside the prompt.
      const word = "carousel";
      const at = prompt.indexOf(word);
      await asked.scrollIntoViewIfNeeded();
      await drag(await point(asked, at), await point(asked, at + word.length));
      expect(await clipboard(), label + " partial").toBe(word);
      // The full prompt and the full reply.
      await asked.click({ clickCount: 3 });
      expect((await clipboard()).trim(), label + " prompt").toBe(prompt);
      await reply.scrollIntoViewIfNeeded();
      await reply.click({ clickCount: 3 });
      expect((await clipboard()).trim(), label + " reply").toBe(replyText.trim());
      // One drag across the prompt and the reply.
      await asked.scrollIntoViewIfNeeded();
      await drag(await point(asked, 0), await point(reply, replyText.length));
      const both = await clipboard();
      expect(both, label + " drag").toContain(prompt);
      expect(both, label + " drag").toContain(replyText.trim());
      excludes(both);
    }

    await openCart(page);
    await check("desktop");
    // After the full menu drawer opens and closes, selection still works.
    await page.getByRole("list", { name: "Matching dishes" }).last().getByRole("button", { name: "View menu" }).first().click();
    await expect(page.getByText(`${shop} has 15 dishes; 14 fit vegetarian.`)).toBeVisible();
    await page.getByRole("button", { name: "Browse full menu" }).last().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await check("after drawer");

    await page.setViewportSize({ width: 390, height: 844 });
    await check("mobile");
  });
});
