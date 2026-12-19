import { expect, test } from "@playwright/test";

const startupTimeout = 20_000;

test("orbital fixture is pixelated, deterministic, and within its draw budget @ui", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/?test=menu_planet&debug=1");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    {
      timeout: startupTimeout,
    },
  );
  const canvas = page.locator(".menu-planet__canvas");
  await expect(canvas).toHaveAttribute("width", "640");
  await expect(canvas).toHaveAttribute("height", "360");
  await expect(canvas).toHaveCSS("image-rendering", "pixelated");
  const draws = Number(
    (await page.locator(".menu-planet__debug").textContent())?.match(
      /: (\d+) \//,
    )?.[1],
  );
  expect(draws).toBeGreaterThan(0);
  expect(draws).toBeLessThanOrEqual(8);
  await expect(page.getByRole("button", { name: "Music" })).toHaveCount(0);
  await page.locator(".menu-planet__debug").evaluate((overlay) => {
    overlay.hidden = true;
  });
  await expect(canvas).toHaveScreenshot("menu-planet.png", {
    maxDiffPixelRatio: 0.015,
  });
  expect(errors).toEqual([]);
});

test("the separate portrait preview plays music only after activation @ui", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?view=menu_planet");
  await expect(page.getByRole("heading", { name: "VGDev Town" })).toBeVisible({
    timeout: startupTimeout,
  });
  const music = page.getByRole("button", { name: "Music" });
  await expect(music).toHaveAttribute("aria-pressed", "false");
  const audioRequest = page.waitForResponse((response) =>
    /menu-theme(?:-[\w-]+)?\.mp3$/.test(response.url()),
  );
  await music.click();
  expect((await audioRequest).ok()).toBe(true);
  await expect(music).toHaveAttribute("aria-pressed", "true");
  await music.click();
  await expect(music).toHaveAttribute("aria-pressed", "false");
  await page.goto("/");
  await expect(page.locator(".menu-planet")).toHaveCount(0);
  await expect(page.locator(".new-game-menu")).toBeVisible({
    timeout: startupTimeout,
  });
});
