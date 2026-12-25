import { expect, type Page } from "@playwright/test";

// With a recommendation feature on, an empty chat opens with a welcome turn. Specs that
// start a conversation wait for it to finish so their own first message is not raced.
const on = (value?: string) => /^(?:1|true|on|yes)$/i.test(value?.trim() ?? "");
export const welcomeOn = on(process.env.ENABLE_MEMORY) || on(process.env.ENABLE_TIME_HINTS);

export async function openGenie(page: Page, path = "/genie") {
  const welcome = welcomeOn ? page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST") : null;
  await page.goto(path);
  if (!welcome) return;
  expect(await (await welcome).text()).toContain("event: done");
  await expect(page.getByRole("status").filter({ hasText: "Working on it…" })).toHaveCount(0);
}
