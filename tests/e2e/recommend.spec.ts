import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { eq, sql } from "drizzle-orm";
import { createDatabase } from "../../src/db/client";
import { dishes, orderItems, orders, previews, profiles, restaurants, user } from "../../src/db/schema";
import { testDatabaseUrl } from "../integration/database";
import { cartLine, openCart } from "./cart";

// P07.6 browser checks: welcome cards, reasons, reorder badge, saved batches and
// "back to the previous options", on mobile and desktop widths. Runs only when the fixture server has the
// recommendation flags on and a pinned lunch clock:
//   ENABLE_MEMORY=1 ENABLE_TIME_HINTS=1 TWIGGY_TEST_CLOCK=2026-12-23T13:00:00+05:30
const on = (value?: string) => /^(?:1|true|on|yes)$/i.test(value ?? "");
const enabled = on(process.env.ENABLE_MEMORY) && on(process.env.ENABLE_TIME_HINTS) && Boolean(process.env.TWIGGY_TEST_CLOCK);
const emails: string[] = [];

async function register(page: Page, origin: string) {
  const email = `recommend-${randomUUID()}@example.com`;
  emails.push(email);
  const headers = { Origin: origin };
  expect((await page.request.post("/api/auth/sign-up/email", { headers, data: { name: "Recommend Test", email, password: randomUUID() } })).status()).toBe(200);
  expect((await page.request.put("/api/profile", { headers, data: { city: "Bengaluru", address: "Recommend Test Road", diet: "veg", allergens: [], budget: null } })).status()).toBe(200);
  return email;
}

/** Test database only: delivered orders for the isolated test account. */
async function deliver(email: string, dishId: string, secondsAgo: number) {
  const { db, pool } = createDatabase(testDatabaseUrl!);
  try {
    const [owner] = await db.select({ id: profiles.id }).from(profiles).innerJoin(user, eq(profiles.authUserId, user.id)).where(eq(user.email, email));
    const [line] = await db.select({ name: dishes.name, price: dishes.pricePaise, restaurantId: dishes.restaurantId, restaurant: restaurants.name })
      .from(dishes).innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId)).where(eq(dishes.id, dishId));
    const { rows } = await db.execute<{ at: string }>(sql`select (clock_timestamp() - make_interval(secs => ${secondsAgo}))::text as at`);
    const at = sql`${rows[0].at}::timestamptz`;
    const [preview] = await db.insert(previews).values({
      ownerId: owner.id, tokenDigest: Buffer.from(randomUUID().replace(/-/g, "").repeat(2), "hex"), mode: "personal", binding: "test:" + randomUUID(),
      cartVersion: 0, profileRevision: 0, snapshot: {} as never, required: 1, approved: 1, status: "consumed",
      createdAt: at as never, expiresAt: sql`${rows[0].at}::timestamptz + interval '5 minutes'` as never, consumedAt: at as never,
    }).returning({ id: previews.id });
    const [order] = await db.insert(orders).values({
      ownerId: owner.id, previewId: preview.id, restaurantId: line.restaurantId, restaurantName: line.restaurant, addressSnapshot: { address: "Test" } as never,
      totalPaise: line.price, etaMinutes: 30, placedAt: at as never,
    }).returning({ id: orders.id });
    await db.insert(orderItems).values({ ownerId: owner.id, orderId: order.id, dishId, name: line.name, unitPaise: line.price, quantity: 1, metadata: {} });
  } finally { await pool.end(); }
}

for (const viewport of [{ name: "mobile", width: 390, height: 844 }, { name: "desktop", width: 1280, height: 900 }]) {
  test.describe(`P07.6 recommendations (${viewport.name})`, () => {
    test.skip(!testDatabaseUrl || process.env.TWIGGY_LIVE_BROWSER === "1" || !enabled, "Needs the fixture server with recommendation flags on.");
    test.setTimeout(150_000);
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test.afterAll(async () => {
      const { db, pool } = createDatabase(testDatabaseUrl!);
      try {
        for (const email of emails.splice(0)) {
          const [owner] = await db.select({ id: profiles.id }).from(profiles).innerJoin(user, eq(profiles.authUserId, user.id)).where(eq(user.email, email));
          if (owner) await db.delete(orders).where(eq(orders.ownerId, owner.id));
          await db.delete(user).where(eq(user.email, email));
        }
      } finally { await pool.end(); }
    });

    test("welcome cards, reasons, reload, saved batches and back", async ({ page, baseURL }) => {
      const email = await register(page, baseURL!);
      const { db, pool } = createDatabase(testDatabaseUrl!);
      const seeded = await db.select({ id: dishes.id }).from(dishes).where(eq(dishes.id, "D1815")).finally(() => pool.end());
      test.skip(seeded.length === 0, "Needs the seeded catalogue.");
      for (const seconds of [600, 1_200]) await deliver(email, "D1815", seconds);

      async function send(text: string) {
        await page.getByLabel("Message Genie").fill(text);
        const response = page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST");
        await page.getByRole("button", { name: "Send", exact: true }).click();
        expect(await (await response).text()).toContain("event: done");
        await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
      }

      // An empty chat opens with up to three welcome cards and no typed message.
      const welcomeReply = page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST");
      await page.goto("/genie");
      expect(await (await welcomeReply).text()).toContain("event: done");
      const welcome = page.getByRole("region", { name: "Lunch ideas for you" });
      await expect(welcome.getByRole("article")).toHaveCount(3);
      await expect(page.getByText("Suggestions for you", { exact: true })).toHaveCount(0);
      await expect(page.getByText(/^Here are a few lunch ideas/)).toBeVisible();
      const first = welcome.getByRole("article").first();
      await expect(first).toHaveAttribute("aria-label", "Option 1: Kadai Paneer (Regular)");
      await expect(first.getByText("Your usual", { exact: true })).toBeVisible();
      await expect(first.getByText(/^Ordered 2 times · ₹\d+ now$/)).toBeVisible();
      const labels = await welcome.getByRole("article").evaluateAll((cards) => cards.map((card) => card.getAttribute("aria-label")));
      expect(new Set(labels.map((label) => label!.replace(/^Option \d: /, "").replace(/ \((?:Regular|Large|Special|Combo)\)$/, ""))).size).toBe(3);

      // Reload shows the same saved cards; no new welcome turn is sent.
      await page.reload();
      await expect(page.getByRole("region", { name: "Lunch ideas for you" }).getByRole("article")).toHaveCount(3);
      expect(await page.getByRole("region", { name: "Lunch ideas for you" }).getByRole("article")
        .evaluateAll((cards) => cards.map((card) => card.getAttribute("aria-label")))).toEqual(labels);

      // "the second one" refers to the welcome card numbered 2.
      const second = labels[1]!.replace(/^Option 2: /, "");
      await send("add the second one");
      await openCart(page);
      await expect(cartLine(page, `1 × ${second}`)).toBeVisible();
      if (viewport.width < 1024) await page.keyboard.press("Escape");

      // Saved batch: 10 shown, more reveals 11-20 without a new search, back restores 1-10.
      await send("Show me lunch ideas");
      const batch = page.getByRole("region", { name: "Lunch ideas" }).last();
      await expect(batch.getByRole("article")).toHaveCount(10);
      await expect(batch.getByRole("article").first()).toHaveAttribute("aria-label", /^Option 1: /);
      const firstTen = await batch.getByRole("article").evaluateAll((cards) => cards.map((card) => card.getAttribute("aria-label")));
      const more = page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST");
      await batch.getByRole("button", { name: "Show more options" }).click();
      const moreStream = await (await more).text();
      expect(moreStream).not.toContain("search_restaurants");
      await expect(page.getByRole("article", { name: /^Option 11: / })).toBeVisible();
      await expect(page.getByRole("article", { name: /^Option 20: / })).toBeVisible();
      // After a new list, "back" restores the saved batch with the same numbers and no new search.
      await send("show me dosas");
      const back = page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST");
      await page.getByLabel("Message Genie").fill("go back to the previous options");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      expect(await (await back).text()).not.toContain("search_restaurants");
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
      const restored = page.getByRole("region", { name: "Lunch ideas" }).last();
      const restoredLabels = await restored.getByRole("article").evaluateAll((cards) => cards.map((card) => card.getAttribute("aria-label")));
      expect(restoredLabels).toHaveLength(20);
      expect(restoredLabels.slice(0, 10)).toEqual(firstTen);

      // A new restriction ranks a fresh list instead of revealing saved choices.
      await send("only ones that arrive within 30 minutes");
      const fresh = page.getByRole("region").last();
      await expect(fresh.getByRole("article").first()).toHaveAttribute("aria-label", /^Option 1: /);
      const etas = await fresh.getByRole("article").evaluateAll((cards) =>
        cards.map((card) => Number([...card.querySelectorAll("span")].map((node) => /^(\d+) min · /.exec(node.textContent ?? "")?.[1]).find(Boolean) ?? "999")));
      expect(etas.length).toBeGreaterThan(0);
      expect(etas.every((eta) => eta <= 30)).toBe(true);

      // Reasons are short owner text; private codes never reach the page.
      const html = await page.content();
      expect(html).not.toContain("twiggy.genie/reasons");
      expect(html).not.toMatch(/"code":"(?:affinity|familiarity|affordability)"/);
      // No horizontal page overflow at this width.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    });
  });
}
