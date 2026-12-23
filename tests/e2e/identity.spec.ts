import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { testDatabaseUrl } from "../integration/database";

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
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole("link", { name: "Sign up" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Browser Diner");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign up", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/onboarding$/);

  await page.getByLabel("City", { exact: true }).selectOption("Pune");
  await page.getByLabel("Street address").fill("Example Road");
  await page.getByLabel("Eggetarian", { exact: true }).check();
  await expect(page.getByRole("button", { name: "Save profile" })).toBeDisabled();
  await page.getByLabel("Peanuts", { exact: true }).check();
  await page.getByLabel("Default budget").fill("0");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page).toHaveURL(/\/genie$/);

  await page.getByRole("link", { name: "Profile" }).click();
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
  await expect(page.getByRole("heading", { name: "Set up your profile" })).toBeVisible();
  await page.getByLabel("City", { exact: true }).selectOption("Pune");
  await page.getByLabel("Street address").fill("Example Road");
  await page.getByLabel("Eggetarian", { exact: true }).check();
  await page.getByLabel("Peanuts", { exact: true }).check();
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page).toHaveURL(new URL(review, baseURL!).href);
  expect((await page.request.get("/api/reviews/" + review.split("/").at(-1))).status()).toBe(404);
  await page.goto("/");
  await expect(page).toHaveURL(/\/genie$/);
});
