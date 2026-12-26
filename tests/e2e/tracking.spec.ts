import { randomBytes, randomUUID } from "node:crypto";
import { expect as playwrightExpect, test, type Page } from "@playwright/test";
import { eq, sql } from "drizzle-orm";
import { createDatabase } from "../../src/db/client";
import { dishes, orderItems, orders, previews, profiles, restaurants, user } from "../../src/db/schema";
import { testDatabaseUrl } from "../integration/database";
import { cartLine } from "./cart";
import { openGenie } from "./welcome";

// P07.8 browser journeys for live tracking (approved bonus G3). Order timing is set by
// backdating placed_at in the isolated test database; the app itself is unchanged.
const on = (value?: string) => /^(?:1|true|on|yes)$/i.test(value?.trim() ?? "");
const shopId = "R986";
const dishId = "D9861";
const shop = "Live Tracking Kitchen";
const dish = "Tracker Dosa";
const emails: string[] = [];
const expect = playwrightExpect.configure({ timeout: 20_000 });

async function register(page: Page, origin: string) {
  const email = `tracking-${randomUUID()}@example.com`;
  const headers = { Origin: origin };
  expect((await page.request.post("/api/auth/sign-up/email", { headers, data: { name: "Tracking Browser", email, password: randomUUID() } })).status()).toBe(200);
  emails.push(email);
  expect((await page.request.put("/api/profile", {
    headers, data: { city: "Pune", address: "Tracking Test Road", diet: "veg", allergens: [], budget: 3_000 },
  })).status()).toBe(200);
  return email;
}

async function withDb<T>(run: (db: ReturnType<typeof createDatabase>["db"]) => Promise<T>) {
  const { db, pool } = createDatabase(testDatabaseUrl!);
  try { return await run(db); } finally { await pool.end(); }
}

const ownerOf = (email: string) => withDb(async (db) => (await db.select({ id: profiles.id }).from(profiles)
  .innerJoin(user, eq(profiles.authUserId, user.id)).where(eq(user.email, email)))[0].id);

/** An order placed `secondsAgo` before the database clock (test database only). */
async function placed(email: string, secondsAgo: number) {
  const ownerId = await ownerOf(email);
  return withDb(async (db) => {
    const { rows } = await db.execute<{ at: string }>(sql`select (clock_timestamp() - make_interval(secs => ${secondsAgo}))::text as at`);
    const at = sql`${rows[0].at}::timestamptz`;
    const [preview] = await db.insert(previews).values({
      ownerId, tokenDigest: randomBytes(32), mode: "personal", binding: "test:" + randomUUID(), cartVersion: 0, profileRevision: 0,
      snapshot: {} as never, required: 1, approved: 1, status: "consumed", createdAt: at as never,
      expiresAt: sql`${rows[0].at}::timestamptz + interval '5 minutes'` as never, consumedAt: at as never,
    }).returning({ id: previews.id });
    const [order] = await db.insert(orders).values({
      ownerId, previewId: preview.id, restaurantId: shopId, restaurantName: shop, addressSnapshot: { address: "Test" } as never,
      totalPaise: 10_000, etaMinutes: 30, placedAt: at as never,
    }).returning({ id: orders.id });
    await db.insert(orderItems).values({ ownerId, orderId: order.id, dishId, name: dish, unitPaise: 10_000, quantity: 1, metadata: {} });
    return order.id;
  });
}

/** Move an order further into the simulated timeline (test database only). */
const age = (orderId: string, seconds: number) => withDb(async (db) => {
  const [order] = await db.select({ previewId: orders.previewId }).from(orders).where(eq(orders.id, orderId));
  const shift = sql`make_interval(secs => ${seconds})`;
  await db.update(orders).set({ placedAt: sql`placed_at - ${shift}` }).where(eq(orders.id, orderId));
  if (order?.previewId) await db.update(previews).set({ createdAt: sql`created_at - ${shift}`, expiresAt: sql`expires_at - ${shift}`, consumedAt: sql`consumed_at - ${shift}` })
    .where(eq(previews.id, order.previewId));
});

async function hide(page: Page, hidden: boolean) {
  await page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state ? "hidden" : "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

test.describe("P07.8 live order tracking", () => {
  test.skip(!testDatabaseUrl || process.env.TWIGGY_LIVE_BROWSER === "1" || !on(process.env.ENABLE_TRACKING_STREAM),
    "Live tracking journeys run with ENABLE_TRACKING_STREAM on against the isolated database.");
  test.setTimeout(120_000);

  test.beforeAll(() => withDb(async (db) => {
    await db.insert(restaurants).values({
      id: shopId, name: shop, city: "Pune", cuisine: "South Indian", description: "",
      lat: 18.52, lng: 73.85, rating: 5, isOpen: true, openHours: "", priceBand: 1,
    }).onConflictDoNothing();
    await db.insert(dishes).values({
      id: dishId, name: dish, restaurantId: shopId, vegType: "veg", jainFriendly: false,
      pricePaise: 10_000, spiceLevel: 0, allergens: [], prepMinutes: 1, rating: 5,
    }).onConflictDoNothing();
  }));

  test.afterAll(() => withDb(async (db) => {
    for (const email of emails) {
      const [owner] = await db.select({ id: profiles.id }).from(profiles).innerJoin(user, eq(profiles.authUserId, user.id)).where(eq(user.email, email));
      if (owner) await db.delete(orders).where(eq(orders.ownerId, owner.id));
      await db.delete(user).where(eq(user.email, email));
    }
    await db.delete(dishes).where(eq(dishes.id, dishId));
    await db.delete(restaurants).where(eq(restaurants.id, shopId));
  }));

  if (process.env.TWIGGY_REALTIME === "1") test("unaccelerated 150s lifecycle reconnects and stops", async ({ page, baseURL }) => {
    test.setTimeout(215_000);
    const email = await register(page, baseURL!);
    const order = await placed(email, 0);
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes(`/api/orders/${order}/`) || request.url().endsWith("/api/chat")) requests.push(request.url());
    });
    await page.goto(`/orders/${order}`);
    for (const label of ["Placed", "Accepted", "Preparing", "Out for delivery", "Delivered"]) {
      await expect(page.getByRole("status").filter({ hasText: new RegExp("^" + label + "$") })).toBeVisible({ timeout: 75_000 });
      if (label === "Accepted") await expect(page.getByRole("button", { name: "Cancel order" })).toBeVisible();
      if (label === "Preparing") await expect(page.getByRole("button", { name: "Cancel order" })).toHaveCount(0);
    }
    expect(requests.filter(url => url.includes("/events")).length).toBeGreaterThanOrEqual(3);
    expect(requests.some(url => url.endsWith("/api/chat"))).toBe(false);
    const count = requests.length;
    await page.waitForTimeout(8_000);
    expect(requests).toHaveLength(count);
  });

  test("the order page follows the stream, pauses while hidden and stops at delivery", async ({ page, baseURL }) => {
    const email = await register(page, baseURL!);
    const order = await placed(email, 12);
    const streams: string[] = [];
    page.on("request", (request) => { if (request.url().includes(`/api/orders/${order}/`)) streams.push(request.url()); });
    await page.goto(`/orders/${order}`);
    // Record what the single live region announces.
    await page.evaluate(() => {
      const region = document.querySelector('[role="status"]')!;
      const said: string[] = [region.textContent ?? ""];
      new MutationObserver(() => { if (said.at(-1) !== region.textContent) said.push(region.textContent ?? ""); })
        .observe(region, { childList: true, characterData: true, subtree: true });
      (window as unknown as { said: string[] }).said = said;
    });
    await expect(page.getByText("Simulated delivery timeline", { exact: false })).toBeVisible();
    await expect(page.getByText(/^Cancellation closes in \d+s$/)).toBeVisible();
    // No click and no message: the stream moves the card at the 15-second boundary.
    await expect(page.getByRole("status").filter({ hasText: /^Accepted$/ })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("order-verified")).toContainText("live");

    await hide(page, true);
    await page.waitForTimeout(500);
    const hiddenAt = streams.length;
    await page.waitForTimeout(6_000);
    expect(streams.length).toBe(hiddenAt);
    await age(order, 150);
    await hide(page, false);
    // Returning revalidates at once and the late jump reaches the terminal state.
    await expect(page.getByRole("status").filter({ hasText: /^Delivered$/ })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("button", { name: "Cancel order" })).toHaveCount(0);
    const settled = streams.length;
    await page.waitForTimeout(7_000);
    expect(streams.length).toBe(settled);
    expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual(["Placed", "Accepted", "Delivered"]);
  });

  test("Genie keeps distinct receipts and stops live tracking on sign out", async ({ page, baseURL }) => {
    const email = await register(page, baseURL!);
    await openGenie(page);
    await page.getByRole("textbox", { name: "Message Genie" }).fill(`Show ${dish}`);
    const searched = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    expect(await (await searched).text()).toContain("event: done");
    await page.getByRole("list", { name: "Matching dishes" }).last().getByRole("listitem").filter({ hasText: shop }).getByRole("button", { name: "View menu" }).click();
    await page.getByRole("list", { name: "Menu dishes" }).last().getByRole("button", { name: "Add to cart" }).click();
    await expect(cartLine(page, `1 × ${dish}`)).toBeVisible();
    await page.getByRole("button", { name: "Review order", exact: true }).click();
    await page.getByRole("region", { name: "Order review" }).getByRole("button", { name: "Approve ₹100", exact: true }).click();
    const receipt = page.getByRole("region", { name: "Order receipt" });
    await expect(receipt).toHaveCount(1);
    await expect(receipt.getByRole("status").filter({ hasText: /^Placed$/ })).toBeVisible();
    const ownerId = await ownerOf(email);
    const [order] = await withDb((db) => db.select({ id: orders.id }).from(orders).where(eq(orders.ownerId, ownerId)));
    await age(order.id, 14);
    await expect(receipt.getByRole("status").filter({ hasText: /^Accepted$/ })).toBeVisible({ timeout: 10_000 });
    await receipt.getByRole("button", { name: "Cancel order", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel order", exact: true }).click();
    await expect(receipt.getByRole("status").filter({ hasText: /^Cancelled$/ })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("region", { name: "Order receipt" })).toHaveCount(1);
    await expect(page.getByRole("region", { name: "Order receipt" }).getByRole("status").filter({ hasText: /^Cancelled$/ })).toBeVisible();
    await page.getByRole("list", { name: "Menu dishes" }).last().getByRole("button", { name: "Add to cart" }).click();
    await page.getByRole("button", { name: "Review order", exact: true }).click();
    await page.getByRole("region", { name: "Order review" }).getByRole("button", { name: "Approve ₹100", exact: true }).click();
    await expect(receipt).toHaveCount(2);
    const streams: string[] = [];
    const reads: string[] = [];
    page.on("request", request => {
      if (request.url().endsWith("/events")) streams.push(request.url());
      if (/\/api\/orders\/[^/]+\/action$/.test(request.url())) reads.push(request.url());
    });
    // The second receipt may still connect on the old document while reload starts.
    page.once("framenavigated", () => { streams.length = 0; reads.length = 0; });
    await page.reload();
    await expect(receipt).toHaveCount(2);
    await expect(receipt.first().getByRole("status").filter({ hasText: /^Cancelled$/ })).toBeVisible();
    await expect(receipt.last().getByRole("status").filter({ hasText: /^(Placed|Accepted)$/ })).toBeVisible();
    expect(new Set(await receipt.getByRole("link").evaluateAll(links => links.map(link => link.getAttribute("href")))).size).toBe(2);
    await expect(receipt.last().getByTestId("order-verified")).toContainText("live");
    expect(reads).toHaveLength(2);
    expect(new Set(reads).size).toBe(2);
    await expect.poll(() => streams.length).toBe(1);
    const activeStream = streams[0];
    expect(activeStream.endsWith(`/api${await receipt.last().getByRole("link").getAttribute("href")}/events`)).toBe(true);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
    await expect(receipt).toHaveCount(0);
    expect(streams).toHaveLength(1);
    expect((await page.request.get(activeStream)).status()).toBe(401);
  });
});
