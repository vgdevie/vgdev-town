import { expect, test } from "@playwright/test";

test("new game menu renders and validates seed", async ({ page }) => {
  await page.goto("/");

  const menu = page.locator("#new-game-menu");
  await expect(menu).toBeVisible();
  await expect(page.locator("#seed-input")).toHaveValue("0");
  await expect(page.locator("#map-size")).toBeVisible();

  await page.locator("#seed-input").fill("-1");
  await page.locator("#create-world").click();
  await expect(page.locator("#seed-error")).toBeVisible();

  await page.screenshot({
    path: "test-results/new-game-menu.png",
    fullPage: true,
  });
});
