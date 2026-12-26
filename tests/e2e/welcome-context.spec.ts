import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { createDatabase } from "../../src/db/client";
import { dishes, orders, profiles, user } from "../../src/db/schema";
import { testDatabaseUrl } from "../integration/database";
import { cartLine } from "./cart";
import { openGenie, welcomeOn } from "./welcome";

// P07.6 final verification: welcome suggestions must not disturb the conversation that
// follows. Seeded catalogue, Bengaluru vegetarian, no history, pinned lunch clock:
//   ENABLE_MEMORY=1 ENABLE_TIME_HINTS=1 TWIGGY_TEST_CLOCK=2026-12-23T13:00:00+05:30
const emails: string[] = [];
const chat = (page: Page) => page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST");
const label = async (article: ReturnType<Page["getByRole"]>) => (await article.getAttribute("aria-label"))!.replace(/^Option \d+: /, "");

async function register(page: Page, origin: string) {
  const email = `welcome-${randomUUID()}@example.com`;
  emails.push(email);
  const headers = { Origin: origin };
  expect((await page.request.post("/api/auth/sign-up/email", { headers, data: { name: "Welcome Test", email, password: randomUUID() } })).status()).toBe(200);
  expect((await page.request.put("/api/profile", { headers, data: { city: "Bengaluru", address: "Welcome Test Road", diet: "veg", allergens: [], budget: null } })).status()).toBe(200);
  return email;
}

async function send(page: Page, text: string) {
  await page.getByLabel("Message Genie").fill(text);
  const response = chat(page);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  expect(await (await response).text()).toContain("event: done");
  await expect(page.getByRole("status").filter({ hasText: "Working on it…" })).toHaveCount(0);
}


test.describe("welcome suggestions and the conversation that follows", () => {
  test.skip(!testDatabaseUrl || process.env.TWIGGY_LIVE_BROWSER === "1" || !welcomeOn || !process.env.TWIGGY_TEST_CLOCK,
    "Needs the fixture server with recommendation flags on and a pinned clock.");
  test.setTimeout(150_000);

  test.beforeAll(async () => {
    const { db, pool } = createDatabase(testDatabaseUrl!);
    const seeded = await db.select({ id: dishes.id }).from(dishes).where(eq(dishes.id, "D1815")).finally(() => pool.end());
    test.skip(seeded.length === 0, "Needs the seeded catalogue.");
  });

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

  test("welcome requests only displayed dish art and preserves the field when a load fails", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    await page.setViewportSize({ width: 390, height: 844 });
    const requested = new Set<string>();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/art/*.webp", async (route) => {
      const path = new URL(route.request().url()).pathname;
      requested.add(path);
      await pending;
      await route.abort();
    });
    await openGenie(page);
    const cards = page.getByRole("region", { name: "Lunch ideas for you" }).getByRole("article");
    const images = cards.locator("img");
    await expect(images).toHaveCount(3);
    await expect(images.first()).toHaveAttribute("loading", "eager");
    await expect(images.nth(1)).toHaveAttribute("loading", "lazy");
    const displayed = await images.evaluateAll(nodes => nodes.map(node => new URL((node as HTMLImageElement).src).pathname));
    const field = cards.first().locator("div[aria-hidden=true]").first();
    const before = await field.boundingBox();
    release();
    await expect(cards.first().locator("img")).toHaveCount(0);
    await expect(field.locator("svg").first()).toBeVisible();
    expect(await field.boundingBox()).toEqual(before);
    expect(requested.has(displayed[0])).toBe(true);
    expect([...requested].filter(path => !displayed.includes(path))).toEqual([]);
  });

  test("a fresh search after welcome owns the next ordinal", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    await openGenie(page);
    const welcome = page.getByRole("region", { name: "Lunch ideas for you" });
    await expect(welcome.getByRole("article")).toHaveCount(3);
    const welcomeFirst = await label(welcome.getByRole("article").first());
    await send(page, "show me dosas");
    const dosas = page.getByRole("region").filter({ has: page.getByRole("list", { name: "Matching dishes" }) }).last();
    await expect(dosas.getByRole("article").first()).toHaveAttribute("aria-label", /^Option 1: .*Dosa/i);
    const dosaFirst = await label(dosas.getByRole("article").first());
    expect(dosaFirst).not.toBe(welcomeFirst);
    await send(page, "add the 1st one");
    await expect(cartLine(page, `1 × ${dosaFirst}`)).toBeVisible();
  });

  test("a menu opened from a welcome card owns \"add the 1st one\"", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    await openGenie(page);
    const welcome = page.getByRole("region", { name: "Lunch ideas for you" });
    const opened = chat(page);
    await welcome.getByRole("button", { name: "View menu" }).first().click();
    expect(await (await opened).text()).toContain("event: done");
    const menu = page.getByRole("list", { name: "Menu dishes" }).last();
    await expect(menu.getByRole("article").first()).toBeVisible();
    const menuFirst = await label(menu.getByRole("article").first());
    await send(page, "add the 1st one");
    await expect(cartLine(page, `1 × ${menuFirst}`)).toBeVisible();
  });

  test("an ordinal picks from the latest displayed batch, including revealed choices", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    await openGenie(page);
    await send(page, "show me dosas");
    const more = chat(page);
    await page.getByRole("button", { name: "Show more options" }).last().click();
    expect(await (await more).text()).toContain("event: done");
    const twelfth = await label(page.getByRole("article", { name: /^Option 12: / }));
    await send(page, "add the 12th one");
    await expect(cartLine(page, `1 × ${twelfth}`)).toBeVisible();
  });

  test("keeping the cart dismisses a restaurant switch even after a later yes", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    await openGenie(page);
    const cards = page.getByRole("region", { name: "Lunch ideas for you" }).getByRole("article");
    await expect(cards).toHaveCount(3);
    const original = await label(cards.first());
    const other = await label(cards.nth(1));
    await cards.first().getByRole("button", { name: "Add to cart" }).click();
    await expect(cartLine(page, `1 × ${original}`)).toBeVisible();
    await cards.nth(1).getByRole("button", { name: "Add to cart" }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Keep existing cart" }).click();
    await expect(dialog).toHaveCount(0);
    await send(page, "yes");
    await page.reload();
    await expect(cartLine(page, `1 × ${original}`)).toBeVisible();
    await expect(cartLine(page, `1 × ${other}`)).toHaveCount(0);
  });

  test("restaurant switch waits for the cart refresh before accepting replacement", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    await openGenie(page);
    const cards = page.getByRole("region", { name: "Lunch ideas for you" }).getByRole("article");
    await expect(cards).toHaveCount(3);
    const original = await label(cards.first());
    const other = await label(cards.nth(1));
    await cards.first().getByRole("button", { name: "Add to cart" }).click();
    await expect(cartLine(page, `1 × ${original}`)).toBeVisible();
    const release = Promise.withResolvers<void>();
    await page.route("**/api/cart/action", async route => {
      if (route.request().postDataJSON().action === "view") await release.promise;
      await route.continue();
    });
    const replace = page.getByRole("alertdialog").getByRole("button", { name: "Replace cart" });
    try {
      await cards.nth(1).getByRole("button", { name: "Add to cart" }).click();
      await expect(replace).toBeVisible();
      await expect(replace).toBeDisabled();
    } finally { release.resolve(); }
    await replace.click();
    await expect(cartLine(page, `1 × ${other}`)).toBeVisible();
    await expect(cartLine(page, `1 × ${original}`)).toHaveCount(0);
  });

  test("reload and return never repeat the welcome", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    await page.setViewportSize({ width: 360, height: 800 });
    let reads = 0;
    page.on("request", req => {
      if (req.url().endsWith("/api/cart/action") && req.postDataJSON().action === "view") reads++;
    });
    await openGenie(page);
    await expect(page.getByRole("article").first()).toBeInViewport({ ratio: 0.15 });
    expect(reads).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 1440, height: 900 });
    const posts: string[] = [];
    page.on("request", (request) => { if (request.url().endsWith("/api/chat") && request.method() === "POST") posts.push(request.url()); });
    for (let index = 0; index < 2; index++) {
      await page.reload();
      await expect(page.getByRole("region", { name: "Lunch ideas for you" })).toHaveCount(1);
    }
    await page.goto("/genie");
    await expect(page).toHaveURL(/\/genie\/[0-9a-f-]+$/);
    await expect(page.getByRole("region", { name: "Lunch ideas for you" })).toHaveCount(1);
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    await expect(page.getByText(/^Here are a few lunch ideas/)).toHaveCount(1);
  });

  test("a message sent while suggestions load is kept and answered after them", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    let held = false;
    await page.route("**/api/chat", async (route) => {
      if (!held && route.request().method() === "POST") {
        held = true;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
      await route.continue();
    });
    const posts: string[] = [];
    page.on("request", (request) => { if (request.url().endsWith("/api/chat") && request.method() === "POST") posts.push(request.postData() ?? ""); });
    await page.goto("/genie");
    await expect.poll(() => posts.length).toBe(1);
    await page.getByLabel("Message Genie").fill("show me dosas");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Sending your message after the suggestions load…")).toBeVisible();
    await expect(page.getByLabel("Message Genie")).toHaveValue("");
    await expect(page.getByRole("region", { name: "Lunch ideas for you" }).getByRole("article")).toHaveCount(3);
    await expect(page.getByText("show me dosas", { exact: true })).toBeVisible();
    await expect(page.getByRole("list", { name: "Matching dishes" }).last().getByRole("article").first()).toHaveAttribute("aria-label", /^Option 1: .*Dosa/i);
    await expect(page.getByRole("status").filter({ hasText: "Working on it…" })).toHaveCount(0);
    expect(posts).toHaveLength(2);
    expect(JSON.parse(posts[0]).selection).toEqual({ kind: "welcome", ref: "start" });
    expect(JSON.parse(posts[1])).toMatchObject({ text: "show me dosas" });
    expect(JSON.parse(posts[1]).selection).toBeUndefined();
    await page.reload();
    await expect(page.getByText("show me dosas", { exact: true })).toHaveCount(1);
  });

  test("leaving while suggestions load keeps the customer's navigation and one welcome thread", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    let held = false;
    await page.route("**/api/chat", async (route) => {
      if (!held && route.request().method() === "POST") {
        held = true;
        await new Promise((resolve) => setTimeout(resolve, 1_500));
      }
      await route.continue().catch(() => {});
    });
    const posted = page.waitForRequest((request) => request.url().endsWith("/api/chat") && request.method() === "POST");
    await page.goto("/genie");
    await posted;
    await page.getByRole("link", { name: "Profile" }).click();
    await expect(page).toHaveURL(/\/profile$/);
    await expect(page.getByLabel("Default budget")).toBeVisible();
    await page.waitForTimeout(2_500);
    await expect(page).toHaveURL(/\/profile$/);
    await page.unroute("**/api/chat");
    await page.goto("/genie");
    await expect(page).toHaveURL(/\/genie\/[0-9a-f-]+$/);
    await expect(page.getByRole("navigation", { name: "Conversations" }).getByRole("link")).toHaveCount(1);
    await expect(page.getByRole("region", { name: "Lunch ideas for you" })).toHaveCount(1);
    await expect(page.getByText(/^Here are a few lunch ideas/)).toHaveCount(1);
  });

  test("a Genie order above ₹2,000 still needs both approvals after welcome", async ({ page, baseURL }) => {
    const email = await register(page, baseURL!);
    await openGenie(page);
    await send(page, "show me kadai paneer");
    const card = page.getByRole("list", { name: "Matching dishes" }).last().getByRole("article").first();
    const name = await label(card);
    const price = Number(/₹([\d,]+)/.exec((await card.locator("strong").first().textContent()) ?? "")![1].replace(/,/g, ""));
    const quantity = Math.floor(2_000 / price) + 1;
    expect(quantity).toBeLessThanOrEqual(50);
    await card.getByRole("button", { name: "Add to cart" }).click();
    await expect(cartLine(page, `1 × ${name}`)).toBeVisible();
    await send(page, `make it ${quantity}`);
    await expect(cartLine(page, `${quantity} × ${name}`)).toBeVisible();
    await page.getByRole("button", { name: "Review order", exact: true }).click();
    const review = page.getByRole("region", { name: "Order review" });
    const { db, pool } = createDatabase(testDatabaseUrl!);
    try {
      const [owner] = await db.select({ id: profiles.id }).from(profiles).innerJoin(user, eq(profiles.authUserId, user.id)).where(eq(user.email, email));
      await review.getByRole("button", { name: /^Approve ₹/ }).click();
      await expect(review.getByText(/^Approval 2 of 2 · ₹/)).toBeVisible({ timeout: 20_000 });
      await expect(review.getByRole("button", { name: /^Confirm again ₹/ })).toBeEnabled();
      expect(await db.$count(orders, eq(orders.ownerId, owner.id))).toBe(0);
      await review.getByRole("button", { name: /^Confirm again ₹/ }).click();
      await expect(review.getByText("Order placed.", { exact: false })).toBeVisible();
      expect(await db.$count(orders, eq(orders.ownerId, owner.id))).toBe(1);
      const [placed] = await db.select({ total: orders.totalPaise }).from(orders).where(eq(orders.ownerId, owner.id));
      expect(placed.total).toBe(quantity * price * 100);
    } finally { await pool.end(); }
  });
});
