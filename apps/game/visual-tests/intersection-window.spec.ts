import { expect, test } from "@playwright/test";

test("intersection window crosswalk toggle visual reference", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto("/?test=road_catalog");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    {
      timeout: 120_000,
    },
  );
  await page.evaluate(async () => {
    const { createIntersectionPanel } =
      await import("/src/ui/intersection-panel.ts");
    const panel = createIntersectionPanel(
      document.body,
      () => {},
      () => {},
    );
    panel.open([0, 0], true, [120, 100]);
  });

  const dialog = page.locator(".intersection-window__dialog");
  const checkbox = dialog.locator('input[type="checkbox"]');
  await expect(checkbox).toBeChecked();
  await expect(dialog).toHaveScreenshot("intersection-window-enabled.png", {
    animations: "disabled",
    threshold: 0,
    maxDiffPixels: 0,
    timeout: 30_000,
  });

  await checkbox.click();
  await expect(checkbox).not.toBeChecked();
  await expect(dialog).toHaveScreenshot("intersection-window-disabled.png", {
    animations: "disabled",
    threshold: 0,
    maxDiffPixels: 0,
    timeout: 30_000,
  });

  await page
    .locator(".intersection-window")
    .click({ position: { x: 20, y: 20 } });
  await expect(page.locator(".intersection-window")).toBeHidden();
});
