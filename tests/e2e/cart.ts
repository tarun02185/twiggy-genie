import { expect, type Page } from "@playwright/test";

// The cart is one panel: beside the chat on wide screens once it has items or is opened, and a
// sheet on narrower ones. Lines carry their quantity and full dish name as the accessible name.
export const cartPanel = (page: Page) => page.getByRole("complementary", { name: "Your cart" });

export async function openCart(page: Page) {
  const panel = cartPanel(page);
  if (!(await panel.isVisible())) await page.getByRole("button", { name: /^Cart\b/ }).click();
  await expect(panel).toBeVisible();
  return panel;
}

export const cartLine = (page: Page, text: string) => cartPanel(page).getByRole("listitem", { name: text, exact: true });
