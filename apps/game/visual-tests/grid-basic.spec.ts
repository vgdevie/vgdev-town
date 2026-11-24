import { expect, test } from "@playwright/test";

test("grid_basic visual regression", async ({ page }) => {
  await page.goto("/?test=grid_basic");
  await expect(page.locator("#app")).toHaveAttribute("data-test-ready", "true");
  if (process.env.VISUAL_TEST_PERTURB === "1") {
    await page.addStyleTag({ content: ".game-canvas { filter: invert(1); }" });
  }
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "grid-basic.png",
    {
      animations: "disabled",
      threshold: 0,
      maxDiffPixels: 0,
    },
  );
});
