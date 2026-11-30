import { expect, test } from "@playwright/test";

test("road catalog preview visual reference", async ({ page }) => {
  await page.goto("/?test=road_catalog");
  await expect(page.locator("#app")).toHaveAttribute("data-test-ready", "true");
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "road-catalog.png",
    { animations: "disabled", threshold: 0, maxDiffPixels: 0 },
  );
});

test("planned paths for every profile visual reference", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/?test=road_paths");
  await expect(page.locator("#app")).toHaveAttribute("data-test-ready", "true");
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "road-paths.png",
    {
      animations: "disabled",
      threshold: 0,
      maxDiffPixels: 0,
    },
  );
});
