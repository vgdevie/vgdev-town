import { expect, test } from "@playwright/test";
import { ROAD_PREVIEW_VIEWPORT } from "../src/test-scenes/registry";

test("planned paths for every profile visual reference @roads", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(ROAD_PREVIEW_VIEWPORT);
  await page.goto("/?test=road_paths");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 90_000 },
  );
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "road-paths.png",
    {
      animations: "disabled",
      threshold: 0,
      maxDiffPixels: 0,
      timeout: 30_000,
    },
  );
});
