import { expect, test } from "@playwright/test";

test("chunk_seams visual regression", async ({ page }) => {
  await page.goto("/?test=chunk_seams");
  await expect(page.locator("#app")).toHaveAttribute("data-test-ready", "true");
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "chunk-seams.png",
    {
      animations: "disabled",
      threshold: 0,
      maxDiffPixels: 0,
    },
  );
});
