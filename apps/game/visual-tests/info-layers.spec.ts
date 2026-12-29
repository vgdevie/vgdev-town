import { expect, test } from "@playwright/test";

test("debug field on a slope @terrain @chunks", async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (/BJS - .*error/i.test(message.text())) errors.push(message.text());
  });
  await page.goto("/?test=chunk_seams&shadows=on&layer=debug-ground");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 120_000 },
  );
  // Past the white world transition and the first layer update.
  await page.waitForTimeout(1500);
  await expect(page).toHaveScreenshot("info-layer-field-slope.png", {
    maxDiffPixelRatio: 0.01,
    timeout: 60_000,
  });
  expect(errors).toEqual([]);
});
