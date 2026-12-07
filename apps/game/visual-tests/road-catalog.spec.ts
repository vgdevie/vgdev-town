import { expect, test } from "@playwright/test";

test("road catalog preview visual reference", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto("/?test=road_catalog");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 180_000 },
  );
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "road-catalog.png",
    {
      animations: "disabled",
      threshold: 0,
      maxDiffPixels: 0,
      timeout: 30_000,
    },
  );
});

test("planned paths for every profile visual reference", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/?test=road_paths");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 20_000 },
  );
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "road-paths.png",
    {
      animations: "disabled",
      threshold: 0,
      maxDiffPixels: 0,
    },
  );
});

for (const camera of [0, 1, 2]) {
  test(`diagonal junctions visual reference camera ${camera}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(`/?test=road_diagonal_intersections&camera=${camera}`);
    await expect(page.locator("#app")).toHaveAttribute(
      "data-test-ready",
      "true",
    );
    await expect(page.locator(".game-canvas")).toHaveScreenshot(
      `road-diagonal-${camera}.png`,
      {
        animations: "disabled",
        threshold: 0,
        maxDiffPixels: 0,
      },
    );
  });
}
