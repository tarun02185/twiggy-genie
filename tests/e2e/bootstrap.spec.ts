import { expect, test } from "@playwright/test";
import { testDatabaseUrl } from "../integration/database";

for (const width of [360, 1440]) {
  test(`the production shell renders at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });

    const response = await page.goto("/");

    expect(response?.status()).toBe(200);
    await expect(page).toHaveTitle("Twiggy Genie");
    const heading = testDatabaseUrl ? "Welcome back" : "Twiggy Genie";
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(252, 249, 243)");

    const contentWidth = await page.locator("html").evaluate((html) => html.scrollWidth);
    expect(contentWidth).toBeLessThanOrEqual(width);
  });
}
