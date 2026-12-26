import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { testDatabaseUrl } from "../integration/database";
import { welcomeOn } from "./welcome";

// With a recommendation feature on, Genie opens a welcome conversation and its URL gains the thread ID.
const genieHome = welcomeOn ? /\/genie(?:\/[0-9a-f-]+)?$/ : /\/genie$/;

test("failed signup and login let the user keep typing after an error", async ({ page, request, baseURL }) => {
  test.skip(!testDatabaseUrl, "Set TEST_DATABASE_URL to the isolated test database.");
  const account = { name: "Focus Diner", email: `focus-${randomUUID()}@example.com`, password: randomUUID() };
  const registered = await request.post("/api/auth/sign-up/email", {
    headers: { Origin: baseURL! }, data: account,
  });
  expect(registered.ok()).toBe(true);

  for (const mode of ["signup", "login"] as const) {
    const signingUp = mode === "signup";
    await page.goto("/" + mode);
    const fields = signingUp ? ["Name", "Email", "Password"] : ["Email", "Password"];
    for (const label of fields) {
      if (signingUp) await page.getByLabel("Name", { exact: true }).fill(account.name);
      await page.getByLabel("Email", { exact: true }).fill(account.email);
      await page.getByLabel("Password", { exact: true }).fill(signingUp ? account.password : "incorrect-password");
      await page.getByRole("button", { name: signingUp ? "Create account" : "Log in", exact: true }).click();
      const alert = page.locator("form [role=alert]");
      await expect(alert).toBeFocused();
      if (signingUp) await expect(alert).toContainText("If you’ve signed up before, log in.");

      const field = page.getByLabel(label, { exact: true });
      await field.click();
      await page.keyboard.press("End");
      const before = await field.inputValue();
      await page.keyboard.type("abc");
      await expect(field).toBeFocused();
      expect(await field.inputValue() === before + "abc").toBe(true);
      await expect(alert).toHaveCount(0);
    }
  }
});

test("serves the evaluation token contract over HTTP", async ({ request }) => {
  test.skip(!testDatabaseUrl, "Set TEST_DATABASE_URL to the isolated test database.");

  const response = await request.post("/api/eval/token", {
    data: { city: "Bengaluru", diet: "veg", allergens: ["peanuts"], budget: 500 },
  });
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-store");
  const body = await response.json();
  expect(Object.keys(body)).toEqual(["token"]);
  expect(typeof body.token).toBe("string");
});

test("signs up, completes onboarding, edits the profile, and signs out", async ({ page }) => {
  test.skip(!testDatabaseUrl, "Set TEST_DATABASE_URL to the isolated test database.");

  const email = `browser-${randomUUID()}@example.com`;
  const password = randomUUID();
  const credentialPosts: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && path.startsWith("/api/auth/")) credentialPosts.push(path);
  });
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole("link", { name: "Create account" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Browser Diner");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
  expect(credentialPosts).toEqual(["/api/auth/sign-up/email"]);
  await page.reload();
  await expect(page.getByLabel("City", { exact: true })).toBeVisible();
  await page.goto("/");
  await expect(page).toHaveURL(/\/onboarding$/);

  await page.getByLabel("City", { exact: true }).selectOption("Pune");
  await page.getByLabel("Street address").fill("Example Road");
  await page.getByLabel("Eggetarian", { exact: true }).check();
  await expect(page.getByRole("button", { name: "Save and continue" })).toBeDisabled();
  await page.getByLabel("Peanuts", { exact: true }).check();
  await page.getByLabel("Default budget").fill("0");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page).toHaveURL(genieHome);
  await expect(page.getByRole("heading", { name: /, Browser\?$/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Browser Diner.*Profile/ })).toBeVisible();
  await page.goto("/onboarding");
  await expect(page).toHaveURL(genieHome);

  await page.getByRole("link", { name: "Profile" }).click();
  await expect(page.getByRole("heading", { name: "Profile", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  const header = page.getByRole("banner");
  const logo = header.getByRole("link", { name: "Twiggy Genie", exact: true });
  const logout = header.getByRole("button", { name: "Sign out" });
  await expect(logo).toBeVisible();
  await expect(logout).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const rightEdge = await logo.evaluate(node => node.getBoundingClientRect().right);
  expect(rightEdge).toBeLessThanOrEqual(await logout.evaluate(node => node.getBoundingClientRect().left));
  await page.getByRole("tab", { name: "Preferences" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("textbox", { name: "Connection label" })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByLabel("Default budget")).toHaveValue("0");
  await expect(page.getByLabel("Peanuts", { exact: true })).toBeChecked();
  await page.getByLabel("Default budget").fill("");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Profile saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Default budget")).toHaveValue("");

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/profile");
  await expect(page).toHaveURL(/\/login\?next=%2Fprofile$/);
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(genieHome);
  await page.goto("/");
  await expect(page).toHaveURL(genieHome);
});

test("registration recovers when the new browser session is missing", async ({ page, context }) => {
  test.skip(!testDatabaseUrl, "Set TEST_DATABASE_URL to the isolated test database.");
  const email = `recover-${randomUUID()}@example.com`;
  const password = randomUUID();
  let submissions = 0;
  await page.route("**/api/auth/sign-up/email", async (route) => {
    submissions++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const headers = response.headers();
    delete headers["set-cookie"];
    await context.clearCookies();
    await route.fulfill({ status: response.status(), headers, body: await response.body() });
  });
  await page.goto("/signup?next=%2Forders");
  await page.getByLabel("Name", { exact: true }).fill("Recovery Diner");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "confirm your session" })).toBeVisible();
  await page.getByRole("link", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/login\?next=%2Forders$/);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/onboarding\?next=%2Forders$/);
  expect(submissions).toBe(1);
});

test("an existing login resumes the requested review after profile setup", async ({ page, request, baseURL }) => {
  test.skip(!testDatabaseUrl, "Set TEST_DATABASE_URL to the isolated test database.");
  const email = `returning-${randomUUID()}@example.com`;
  const password = randomUUID();
  const review = `/review/${randomUUID()}`;
  const next = `?next=${encodeURIComponent(review)}`;
  // The API fixture and the browser have independent cookie jars.
  const registration = await request.post("/api/auth/sign-up/email", {
    headers: { Origin: baseURL! }, data: { name: "Returning Diner", email, password },
  });
  expect(registration.ok()).toBe(true);
  await page.goto(review);
  await expect(page).toHaveURL(new URL("/login" + next, baseURL!).href);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(new URL("/onboarding" + next, baseURL!).href);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Your food preferences" })).toBeVisible();
  await page.getByLabel("City", { exact: true }).selectOption("Pune");
  await page.getByLabel("Street address").fill("Example Road");
  await page.getByLabel("Eggetarian", { exact: true }).check();
  await page.getByLabel("Peanuts", { exact: true }).check();
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page).toHaveURL(new URL(review, baseURL!).href);
  expect((await page.request.get("/api/reviews/" + review.split("/").at(-1))).status()).toBe(404);
  await page.goto("/");
  await expect(page).toHaveURL(genieHome);
});
