import { expect, test } from "@playwright/test";

const dishes = [
  "mysore-masala-dosa", "kadai-paneer", "pani-puri", "gulab-jamun", "hyderabadi-chicken-biryani",
  "idli-sambar", "veg-hakka-noodles", "rasmalai", "vada-pav", "veg-thali",
];

test("login slides upwards through the full loop without disturbing the form", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Pause slideshow" })).toBeVisible();
  const images = page.locator("header img");
  await expect(images).toHaveCount(2);
  await expect(page.getByRole("banner").getByRole("img")).toHaveCount(0);
  const email = page.getByLabel("Email", { exact: true });
  await email.fill("diner");
  await page.evaluate(() => document.fonts.ready);
  const initial = await email.boundingBox();

  for (const [i, dish] of dishes.entries()) {
    const next = dishes[(i + 1) % dishes.length];
    await expect(images.first()).toHaveAttribute("src", `/art/${dish}.webp`);
    await expect(images.last()).toHaveAttribute("src", `/art/${next}.webp`);

    // Seek the browser's animations so CI can inspect each midpoint without waiting 36.5s.
    const hold = await page.locator("header").evaluate(header => {
      const [clock] = header.getAnimations({ subtree: true });
      clock.finish();
      return clock.effect!.getTiming().duration;
    });
    expect(hold).toBe(3000);
    await page.waitForFunction(() => {
      const slides = document.querySelectorAll("[data-slide]");
      return slides[0].getAnimations().length && slides[1].getAnimations().length;
    });
    const movement = await images.evaluateAll(nodes => nodes.map(image => {
      const slide = image.parentElement!;
      const [animation] = slide.getAnimations();
      const { duration, easing } = animation.effect!.getTiming();
      animation.pause();
      animation.currentTime = 325;
      const box = slide.getBoundingClientRect();
      const distance = (box.y - slide.parentElement!.getBoundingClientRect().y) / box.height;
      animation.finish();
      return { duration, easing, distance: Math.round(distance * 100) };
    }));
    expect(movement).toEqual([
      { duration: 650, easing: "ease-in-out", distance: -50 },
      { duration: 650, easing: "ease-in-out", distance: 50 },
    ]);
    await expect(images.first()).toHaveAttribute("src", `/art/${next}.webp`);
    expect(await email.boundingBox()).toEqual(initial);
    await expect(email).toBeFocused();
  }
  await page.keyboard.type("@example.com");
  await expect(email).toHaveValue("diner@example.com");
});

test("keyboard pause persists across tab visibility changes", async ({ page }) => {
  await page.goto("/login");
  const control = page.getByRole("button", { name: /slideshow/ });
  const state = () => page.locator("header").evaluate(header => header.getAnimations({ subtree: true })[0].playState);
  const setHidden = (hidden: boolean) => page.evaluate(value => {
    Object.defineProperty(document, "hidden", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  await expect(control).toBeVisible();
  await setHidden(true);
  expect(await state()).toBe("paused");
  await setHidden(false);
  expect(await state()).toBe("running");
  await control.press("Space");
  await expect(control).toHaveAccessibleName("Resume slideshow");
  await setHidden(true);
  await setHidden(false);
  expect(await state()).toBe("paused");
  await control.press("Enter");
  await expect(control).toHaveAccessibleName("Pause slideshow");
  expect(await state()).toBe("running");
});

test("reduced motion keeps the dosa static and signup keeps the tiffin", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/login");
  await expect(page.getByLabel("Email", { exact: true })).toBeEnabled();
  await expect(page.locator("header img")).toHaveAttribute("src", "/art/mysore-masala-dosa.webp");
  await expect(page.getByRole("button", { name: /slideshow/ })).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.getByRole("button", { name: "Pause slideshow" })).toBeVisible();
  await page.getByRole("link", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Create account" })).toBeVisible();
  await expect(page.locator("header img")).toHaveAttribute("src", "/art/tiffin.webp");
  await expect(page.getByRole("button", { name: /slideshow/ })).toHaveCount(0);
});

test("a failed preload leaves the current dish in place", async ({ page }) => {
  await page.route("**/art/kadai-paneer.webp", route => route.abort());
  await page.goto("/login");
  const images = page.locator("header img");
  await expect(images).toHaveCount(2);
  await page.locator("header").evaluate(header => header.getAnimations({ subtree: true })[0].finish());
  await expect(images.last()).toHaveAttribute("src", "/art/pani-puri.webp");
  await expect(images.first()).toHaveAttribute("src", "/art/mysore-masala-dosa.webp");
});
