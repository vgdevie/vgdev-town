import { expect, test } from "@playwright/test";

for (const [width, height] of [
  [844, 390],
  [390, 844],
]) {
  test(
    "population and signed demand select a zone " + width + " @ui @buildings",
    async ({ page }, info) => {
      test.setTimeout(120000);
      await page.setViewportSize({ width, height });
      if (width < height)
        await page.addInitScript(() =>
          Object.defineProperty(navigator, "language", { value: "ru" }),
        );
      await page.goto("/?map=128&preset=plain&seed=0&trees=0");
      const badge = page.locator(".city-demand");
      await expect(badge).toBeVisible({ timeout: 60000 });
      await expect(page.locator(".world-loading")).toBeHidden({
        timeout: 60000,
      });
      await expect(badge.locator("i")).toHaveCount(5);
      await page.screenshot({ path: info.outputPath("hud.png") });
      await badge.click();
      const dialog = page.locator(".demand-details");
      await expect(dialog).toBeVisible();
      await expect(dialog.locator("tbody tr")).toHaveCount(3);
      await expect(dialog.locator(".demand-details__zone")).toHaveCount(5);
      await expect(
        dialog.locator(".demand-details__zone strong").first(),
      ).toHaveText("+100");
      expect(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBeTruthy();
      await page.screenshot({ path: info.outputPath("details.png") });
      await dialog.locator(".demand-details__zone").nth(3).click();
      await expect(dialog).toBeHidden();
      await expect(
        badge.locator(".city-demand__chart span").nth(3),
      ).toHaveClass(/selected/);
      await expect(page.locator('[data-row="zone-demand"]')).toContainText(
        "20",
      );
      await page.screenshot({ path: info.outputPath("selection.png") });
    },
  );
}
