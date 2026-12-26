import { randomUUID } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect as playwrightExpect, test, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { checkoutTools } from "../../src/contracts/checkout";
import { orderTools } from "../../src/contracts/orders";
import { createDatabase } from "../../src/db/client";
import { dishes, orders, profiles, restaurants, user } from "../../src/db/schema";
import { testDatabaseUrl } from "../integration/database";
import { cartLine, cartPanel, openCart } from "./cart";
import { openGenie } from "./welcome";

const shopId = "R987";
const dishId = "D9871";
const shop = "Browser Checkout Kitchen";
const dish = "Review Dosa";
const emails: string[] = [];
const expect = playwrightExpect.configure({ timeout: 20_000 });

async function register(page: Page, origin: string) {
  const email = `checkout-${randomUUID()}@example.com`;
  const password = randomUUID();
  const headers = { Origin: origin };
  expect((await page.request.post("/api/auth/sign-up/email", {
    headers, data: { name: "Checkout Browser", email, password },
  })).status()).toBe(200);
  emails.push(email);
  expect((await page.request.put("/api/profile", {
    headers, data: { city: "Pune", address: "Browser Test Road", diet: "veg", allergens: [], budget: 3_000 },
  })).status()).toBe(200);
  return email;
}

test.describe("checkout over Browser and independent MCP", () => {
  test.skip(!testDatabaseUrl || process.env.TWIGGY_LIVE_BROWSER === "1", "The browser checkout fixture uses the isolated PostgreSQL database.");
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    const { db, pool } = createDatabase(testDatabaseUrl!);
    try {
      await db.insert(restaurants).values({
        id: shopId, name: shop, city: "Pune", cuisine: "South Indian", description: "",
        lat: 18.52, lng: 73.85, rating: 5, isOpen: true, openHours: "", priceBand: 1,
      }).onConflictDoNothing();
      await db.insert(dishes).values({
        id: dishId, name: dish, restaurantId: shopId, vegType: "veg", jainFriendly: false,
        pricePaise: 10_000, spiceLevel: 0, allergens: [], prepMinutes: 1, rating: 5,
      }).onConflictDoNothing();
    } finally {
      await pool.end();
    }
  });

  test.afterAll(async () => {
    const { db, pool } = createDatabase(testDatabaseUrl!);
    try {
      for (const email of emails) {
        const [owner] = await db.select({ id: profiles.id }).from(profiles).innerJoin(user, eq(profiles.authUserId, user.id)).where(eq(user.email, email));
        if (owner) await db.delete(orders).where(eq(orders.ownerId, owner.id));
        await db.delete(user).where(eq(user.email, email));
      }
      await db.delete(dishes).where(eq(dishes.id, dishId));
      await db.delete(restaurants).where(eq(restaurants.id, shopId));
    } finally {
      await pool.end();
    }
  });

  test("resume a selected dish after reload, edit by text and confirm only the displayed review", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    await openGenie(page);
    async function send(text: string) {
      await page.getByLabel("Message Genie").fill(text);
      const response = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      expect(await (await response).text()).toContain("event: done");
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    }
    await send("Show dosa options");
    await page.getByRole("list", { name: "Matching dishes" }).last().getByRole("listitem").filter({ hasText: shop }).getByRole("button", { name: "View menu" }).click();
    await expect(page.getByText(new RegExp(`^${shop} has one dish, and it fits`))).toBeVisible();
    await send("I'll take the first one");
    await expect(cartLine(page, `1 × ${dish}`)).toBeVisible();
    await page.reload();
    await send("Make it two");
    await expect(cartLine(page, `2 × ${dish}`)).toBeVisible();
    await send("Show dosa options within 250");
    await send("Review my order");
    await expect(page.getByRole("button", { name: "Approve ₹200" })).toBeVisible();
    // An explicit revision is the customer's authorization. It updates the cart cap and retires the open review.
    await send("Raise the budget to 350");
    await expect(page.getByText(/^Your budget for this order is now ₹350\./)).toBeVisible();
    await expect(page.getByRole("list", { name: "Active restrictions and preferences" }).getByRole("listitem").filter({ hasText: /^Up to ₹350 · (?:this|raised in) chat$/ })).toBeVisible();
    await expect(page.getByText("₹150 left of ₹350", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve ₹200" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Track order", exact: true })).toHaveCount(0);
    await send("Review my order");
    await expect(page.getByRole("button", { name: "Approve ₹200" })).toBeVisible();
    await send("yes");
    await expect(page.getByRole("link", { name: "Track order", exact: true })).toBeVisible();
    await expect(page.getByText("Your cart is empty.")).toBeVisible();
  });

  test("an expired session leaves the private chat and preserves only a safe return path", async ({ page, baseURL }) => {
    await register(page, baseURL!);
    await openGenie(page);
    await page.getByLabel("Message Genie").fill("Show review dosa");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("list", { name: "Matching dishes" }).last().getByText(shop, { exact: false }).first()).toBeVisible();
    const path = new URL(page.url()).pathname;
    await page.context().clearCookies();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page).toHaveURL(`${baseURL}/login?next=${encodeURIComponent(path)}`, { timeout: 10000 });
    await expect(page.getByLabel("Message Genie")).toHaveCount(0);
  });

  test("a held key cannot approve twice and a lost final reply recovers one receipt", async ({ page, baseURL }) => {
    const email = await register(page, baseURL!);
    await openGenie(page);
    await page.getByLabel("Message Genie").fill("Show eggetarian dosa");
    const completed = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    expect(await (await completed).text()).toContain("event: done");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    const id = new URL(page.url()).pathname.split("/").at(-1);
    const detail = await (await page.request.get(`/api/conversations/${id}`)).json();
    expect(detail.state.hard.diet).toBe("eggetarian");
    const added = await page.request.post("/api/cart/action", { headers: { Origin: baseURL! }, data: {
      client_id: randomUUID(), conversation_id: id, action: "add", args: { dish_id: dishId, quantity: 21, expected_version: 0 },
    } });
    expect(added.status()).toBe(200);
    await page.reload();
    await page.getByRole("button", { name: "Review order", exact: true }).click();
    const review = page.getByRole("region", { name: "Order review" });
    const first = review.getByRole("button", { name: "Approve ₹2,100" });
    await expect(review.getByText(/^Vegetarian · /)).toBeVisible();
    let decisions = 0;
    page.on("request", req => { if (req.url().endsWith("/decision")) decisions++; });
    await first.focus();
    await page.keyboard.down("Enter");
    const heading = review.getByRole("heading", { name: /Approval 2 of 2/ });
    await expect(heading).toBeFocused({ timeout: 8000 });
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    const final = review.getByRole("button", { name: "Confirm again ₹2,100" });
    await final.dispatchEvent("click", { detail: 2 });
    await expect(final).toBeEnabled();
    expect(decisions).toBe(1);
    await page.route("**/api/reviews/*/decision", async route => {
      const committed = await route.fetch();
      expect(committed.ok()).toBe(true);
      await route.abort("failed");
    }, { times: 1 });
    await final.click();
    await expect(review.getByText("Order placed.", { exact: false })).toBeVisible();
    await expect(page.getByText("Your cart is empty.")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("link", { name: "Track order", exact: true })).toHaveCount(1);
    expect(decisions).toBe(2);
    const { db, pool } = createDatabase(testDatabaseUrl!);
    try {
      const [owner] = await db.select({ id: profiles.id }).from(profiles).innerJoin(user, eq(profiles.authUserId, user.id)).where(eq(user.email, email));
      expect(await db.$count(orders, eq(orders.ownerId, owner.id))).toBe(1);
    } finally { await pool.end(); }
  });

  test("Genie checkout reviews the exact total and waits for explicit approval", async ({ page, baseURL }) => {
    const email = await register(page, baseURL!);
    await openGenie(page);
    await page.getByRole("textbox", { name: "Message Genie" }).fill("Show vegetarian dosas");
    const searched = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    expect(await (await searched).text()).toContain("event: done");
    await page.getByRole("list", { name: "Matching dishes" }).last().getByRole("listitem").filter({ hasText: shop }).getByRole("button", { name: "View menu" }).click();
    await expect(page.getByText(new RegExp(`^${shop} has one dish, and it fits`))).toBeVisible();
    await page.getByRole("list", { name: "Menu dishes" }).last().getByRole("button", { name: "Add to cart" }).click();
    await expect(cartLine(page, `1 × ${dish}`)).toBeVisible();
    await page.getByRole("button", { name: `Increase ${dish} quantity` }).click();
    await expect(cartLine(page, `2 × ${dish}`)).toBeVisible();
    await page.getByRole("button", { name: "Review order", exact: true }).click();
    const review = page.getByRole("region", { name: "Order review" });
    await expect(review.getByText("Browser Test Road, Pune", { exact: false })).toBeVisible();
    const { db, pool } = createDatabase(testDatabaseUrl!);
    try {
      const [owner] = await db.select({ id: profiles.id }).from(profiles).innerJoin(user, eq(profiles.authUserId, user.id)).where(eq(user.email, email));
      expect(await db.$count(orders, eq(orders.ownerId, owner.id))).toBe(0);
      await page.getByRole("button", { name: `Decrease ${dish} quantity` }).click();
      await expect(review).toHaveCount(0);
      await page.getByRole("button", { name: `Increase ${dish} quantity` }).click();
      await page.getByRole("button", { name: "Review order", exact: true }).click();
      await expect(review.getByRole("button", { name: "Approve ₹200", exact: true })).toBeVisible();
      await review.getByRole("button", { name: "Decline" }).click();
      await expect(review.getByText("Order declined.", { exact: false })).toBeVisible();
      expect(await db.$count(orders, eq(orders.ownerId, owner.id))).toBe(0);
      await page.getByRole("button", { name: "Review order", exact: true }).click();
      await review.getByRole("button", { name: "Approve ₹200", exact: true }).click();
      await expect(review.getByText("Order placed.", { exact: false })).toBeVisible();
      expect(await db.$count(orders, eq(orders.ownerId, owner.id))).toBe(1);
      await expect(page.getByText("Your cart is empty.")).toBeVisible();
      await page.getByRole("link", { name: "Track order", exact: true }).click();
      await expect(page.getByRole("heading", { name: shop, exact: true, level: 1 })).toBeVisible();
      await page.getByRole("button", { name: "Refresh status" }).click();
      await page.getByRole("button", { name: "Cancel order", exact: true }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Cancel order", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: /^Cancelled$/ })).toBeVisible();
      await page.getByRole("link", { name: "Orders", exact: true }).click();
      await expect(page.getByRole("link").filter({ hasText: shop })).toContainText("Cancelled");
    } finally {
      await pool.end();
    }
  });

  async function searchOffer(page: Page, origin: string) {
    await register(page, origin);
    await openGenie(page);
    const input = page.getByLabel("Message Genie");
    await input.fill("Show review dosa");
    await input.press("Enter");
    await expect(input).toHaveValue("");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    const add = page.getByRole("article").filter({ hasText: shop }).last().getByRole("button", { name: "Add to cart" });
    await expect(add).toBeEnabled();
    return { input, add };
  }

  test("card add then chat checkout retires old totals and locks competing actions during approval", async ({ page, baseURL }) => {
    const { input, add } = await searchOffer(page, baseURL!);
    await add.click();
    await expect(cartPanel(page).getByText("Added Review Dosa. Total ₹100.")).toBeVisible();
    await expect(cartLine(page, "1 × Review Dosa").getByText("1", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Review order", exact: true })).toBeEnabled();
    await input.fill("Review my order");
    await input.press("Enter");
    const waiting = Promise.withResolvers<void>();
    await page.route("**/api/reviews/*/decision", async route => {
      await waiting.promise;
      await route.continue();
    });
    const decision = page.waitForRequest("**/api/reviews/*/decision");
    await page.getByRole("button", { name: "Approve ₹100" }).click();
    await decision;
    try {
      expect.soft(await page.getByRole("button", { name: "Increase Review Dosa quantity" }).isDisabled()).toBe(true);
      expect.soft(await page.getByRole("button", { name: "Edit cart" }).isDisabled()).toBe(true);
      await input.fill("yes");
      expect.soft(await page.getByRole("button", { name: "Send", exact: true }).isDisabled()).toBe(true);
    } finally { waiting.resolve(); }
    await expect(page.getByRole("link", { name: "Track order" })).toHaveCount(1);
    await expect(cartPanel(page).getByText("Your cart is empty.")).toBeVisible();
    await expect(cartPanel(page).getByText(/^Added /)).toHaveCount(0, { timeout: 1500 });
  });

  test("mobile cart recovers a lost edit, rejects a late read and retires a competing review", async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    const { add } = await searchOffer(page, baseURL!);
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let holdRead = true, failRead = false;
    await page.route("**/api/cart/action", async route => {
      const action = route.request().postDataJSON().action;
      if (action === "view" && holdRead) {
        holdRead = false;
        const response = await route.fetch();
        held.resolve();
        await release.promise;
        await route.fulfill({ response });
      } else if (action === "add") {
        expect((await route.fetch()).ok()).toBe(true);
        failRead = true;
        await route.abort();
      } else if (action === "view" && failRead) {
        failRead = false;
        await route.abort();
      } else await route.continue();
    });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await held.promise;
    await add.click();
    const panel = await openCart(page);
    const refresh = panel.getByRole("button", { name: "Refresh cart" });
    await expect(refresh).toBeVisible();
    release.resolve();
    await expect(panel.getByText(/may be out of date/)).toBeVisible({ timeout: 2000 });
    await refresh.click();
    await expect(cartLine(page, "1 × Review Dosa")).toBeVisible();
    await panel.getByRole("button", { name: "Review order" }).click();
    await expect(page.getByRole("dialog", { name: "Your cart" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Review order" })).toBeFocused();
    await expect(page.getByRole("button", { name: "Approve ₹100" })).toBeEnabled();
    const id = new URL(page.url()).pathname.split("/").at(-1);
    const edited = await page.request.post("/api/cart/action", { headers: { Origin: baseURL! }, data: {
      client_id: randomUUID(), conversation_id: id, action: "set", args: { dish_id: dishId, quantity: 2, expected_version: 1 },
    } });
    expect(edited.ok()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByRole("button", { name: /Cart, 2 items/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve ₹100" })).toHaveCount(0);
  });

  test("personal checkout waits for the owner to approve in the browser", async ({ page, browser, baseURL }) => {
    await register(page, baseURL!);
    await page.goto("/profile?tab=connections");
    await page.getByRole("textbox", { name: "Connection label" }).fill("Independent checkout");
    await page.getByRole("button", { name: "Generate token" }).click();
    const token = await page.getByRole("textbox", { name: "New token" }).inputValue();
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("textbox", { name: "New token" })).toHaveCount(0);
    const client = new Client({ name: "independent-checkout-browser-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL("/mcp", baseURL), {
      requestInit: { headers: { Authorization: `Bearer ${token}` }, redirect: "error" },
    });
    await client.connect(transport);
    try {
      const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })).structuredContent;
      expect(await call("search_restaurants", { filters: { query: shop } })).toMatchObject({
        ok: true, data: { matches: [{ restaurant: { restaurant_id: shopId } }] },
      });
      expect(await call("get_menu", { restaurant_id: shopId })).toMatchObject({ ok: true, data: { dishes: [{ dish_id: dishId }] } });
      expect(await call("add_to_cart", { dish_id: dishId })).toMatchObject({ ok: true, data: { version: 1, total: 100 } });
      expect(await call("update_cart_item", { dish_id: dishId, quantity: 2, expected_version: 1 })).toMatchObject({ ok: true, data: { total: 200 } });
      const preview = checkoutTools.preview_order.output.parse(await call("preview_order", {}));
      const pending = preview.data;
      if (!pending?.approval_url) throw new Error("Expected a personal approval URL.");
      const place = () => call("place_order", { confirmation_id: pending.confirmation_id });
      await expect(place()).resolves.toMatchObject({ error: { code: "REVIEW_REQUIRED" } });
      const outsider = await browser.newContext({ baseURL });
      try {
        const other = await outsider.newPage();
        await register(other, baseURL!);
        await other.goto(pending.approval_url);
        await expect(other.getByText("This review is unavailable.", { exact: false })).toBeVisible();
      } finally {
        await outsider.close();
      }
      await page.goto(pending.approval_url);
      await expect(page.getByText("Requested by Independent checkout")).toBeVisible();
      await expect(place()).resolves.toMatchObject({ error: { code: "REVIEW_REQUIRED" } });
      await page.getByRole("button", { name: "Approve ₹200", exact: true }).click();
      await expect(page.getByText("Approved. Return to the MCP client", { exact: false })).toBeVisible();
      const placed = checkoutTools.place_order.output.parse(await place());
      const order = placed.data && "order" in placed.data ? placed.data.order : null;
      expect(order).toMatchObject({ total: 200, status: "PLACED" });
      if (!order) throw new Error("Expected an order.");
      const tracked = orderTools.track_order.output.parse(await call("track_order", { order_id: order.order_id }));
      expect(tracked.data).toMatchObject({ order_id: order.order_id, cancellable: true });
      expect(await call("cancel_order", { order_id: order.order_id })).toMatchObject({ data: { status: "CANCELLED" } });
      await expect(place()).resolves.toMatchObject({ error: { code: "ALREADY_PLACED" } });
    } finally {
      await client.close();
    }
  });
});
