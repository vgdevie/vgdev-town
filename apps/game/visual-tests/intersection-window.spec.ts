import { expect, test } from "@playwright/test";
import { openSourceHarness } from "./source-harness";

test("intersection window crosswalk toggle visual reference @roads", async ({
  page,
}) => {
  await openSourceHarness(page);
  await page.addStyleTag({ url: "/src/style.css" });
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

  await page
    .locator(".intersection-window")
    .click({ position: { x: 20, y: 20 } });
  await expect(page.locator(".intersection-window")).toBeHidden();
});
