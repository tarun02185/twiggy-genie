import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import { createDatabase } from "../../src/db/client";
import { dishes, restaurants } from "../../src/db/schema";
import { testDatabaseUrl } from "../integration/database";
import { cartLine, openCart } from "./cart";
import { openGenie } from "./welcome";

const live = process.env.TWIGGY_LIVE_BROWSER === "1";
const publicTestAddress = "Discovery Test Road";

async function onboard(page: Page, origin: string) {
  const email = `discovery-${randomUUID()}@example.com`;
  const password = randomUUID();
  const headers = { Origin: origin };
  await test.step("Create a signed-in browser identity through the HTTP APIs", async () => {
    const signedUp = await page.request.post("/api/auth/sign-up/email", {
      headers, data: { name: "Discovery Test", email, password },
    });
    expect(signedUp.status()).toBe(200);
    const profile = await page.request.put("/api/profile", {
      headers, data: { city: "Bengaluru", address: publicTestAddress, diet: "veg", allergens: ["peanut"], budget: 500 },
    });
    expect(profile.status()).toBe(200);
  });
  await openGenie(page);
  // The automatic welcome never changes the address; the first own message does.
  await expect(page).toHaveURL(/\/genie$/);
}

test("discovery streams real MCP results and reloads only the owner's conversation", async ({ page, browser, baseURL }) => {
  test.skip(!testDatabaseUrl, "Set TEST_DATABASE_URL to the isolated database.");
  test.setTimeout(90_000);
  const { db, pool } = createDatabase(testDatabaseUrl!);
  let fixtureAdded = false;
  try {
    if (!live) {
      await db.transaction(async (tx) => {
        const [previous] = await tx.select({ name: restaurants.name }).from(restaurants).where(eq(restaurants.id, "R984"));
        const [previousDish] = await tx.select({ restaurantId: dishes.restaurantId }).from(dishes).where(eq(dishes.id, "D9841"));
        if (previous && previous.name !== "Browser Test Dosa House") throw new Error("The reserved discovery test ID belongs to another restaurant.");
        if (previousDish && previousDish.restaurantId !== "R984") throw new Error("The reserved discovery dish ID belongs to another menu.");
        await tx.insert(restaurants).values({
          id: "R984", name: "Browser Test Dosa House", city: "Bengaluru", cuisine: "South Indian",
          description: "Untrusted browser test description", lat: 12.97, lng: 77.59, rating: 4.4, isOpen: true, openHours: "", priceBand: 1,
        }).onConflictDoNothing();
        await tx.insert(dishes).values({
          id: "D9841", restaurantId: "R984", name: "Vegetable Dosa", vegType: "veg", jainFriendly: false,
          allergens: [], spiceLevel: 2, pricePaise: 22000, prepMinutes: 12, rating: 5,
        }).onConflictDoNothing();
      });
      fixtureAdded = true;
    }
    await onboard(page, baseURL!);
    await page.getByLabel("Message Genie").fill("Show vegetarian dosas in Bengaluru");
    const streamed = page.waitForResponse((response) => response.url().endsWith("/api/chat"), { timeout: 45_000 });
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const response = await streamed;
    expect(response.headers()["content-type"]).toContain("text/event-stream");
    const events = await response.text();
    expect(events).toContain('"name":"search_restaurants","phase":"start"');
    expect(events).toContain('"name":"search_restaurants","phase":"end"');
    expect(events).toContain("event: choices");
    expect(events).toContain("event: done");
    expect(events).not.toContain("tg_genie_");
    expect(events).not.toContain(publicTestAddress);
    await expect(page.getByRole("list", { name: "Matching dishes" }).last()).toBeVisible();
    await expect((await openCart(page)).getByText("Your cart is empty.")).toBeVisible();
    const path = new URL(page.url()).pathname;
    expect(path).toMatch(/\/genie\/[0-9a-f-]+$/);

    await page.reload();
    await expect(page.getByText("Show vegetarian dosas in Bengaluru")).toBeVisible();
    await expect(page.getByRole("list", { name: "Matching dishes" }).last()).toBeVisible();
    if (!live) {
      const fixture = page.getByRole("list", { name: "Matching dishes" }).last().getByRole("listitem")
        .filter({ hasText: "Browser Test Dosa House" });
      await fixture.getByRole("button", { name: "View menu" }).click();
      const menu = page.getByRole("list", { name: "Menu dishes" }).last();
      await expect(page.getByText(/^Browser Test Dosa House has one dish, and it fits/)).toBeVisible();
      await expect(menu.getByText("1", { exact: true })).toBeVisible();
      await menu.getByRole("button", { name: "Add to cart" }).click();
      await expect(cartLine(page, "1 × Vegetable Dosa")).toBeVisible();
      await page.getByRole("button", { name: "Increase Vegetable Dosa quantity" }).click();
      await expect(cartLine(page, "2 × Vegetable Dosa")).toBeVisible();
      await page.reload();
      await expect(cartLine(page, "2 × Vegetable Dosa")).toBeVisible();
      await page.getByRole("button", { name: "Remove", exact: true }).click();
      await expect(page.getByText("Your cart is empty.")).toBeVisible();
    }
    const second = await browser.newContext({ baseURL });
    try {
      const other = await second.newPage();
      await other.goto(path);
      expect(new URL(other.url()).searchParams.get("next")).toBe(path);
      await onboard(other, baseURL!);
      await other.goto(path);
      await expect(other.getByRole("heading", { name: "Conversation unavailable" })).toBeVisible();
    } finally {
      await second.close();
    }
  } finally {
    if (fixtureAdded) {
      await db.delete(dishes).where(and(eq(dishes.id, "D9841"), eq(dishes.restaurantId, "R984")));
      await db.delete(restaurants).where(and(eq(restaurants.id, "R984"), eq(restaurants.name, "Browser Test Dosa House")));
    }
    await pool.end();
  }
});
