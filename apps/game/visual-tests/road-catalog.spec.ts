import { expect, test } from "@playwright/test";

test("road catalog preview visual reference", async ({ page }) => {
  await page.goto("/?test=road_catalog");
  await expect(page.locator("#app")).toHaveAttribute("data-test-ready", "true");
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "road-catalog.png",
    { animations: "disabled", threshold: 0, maxDiffPixels: 0 },
  );
});
