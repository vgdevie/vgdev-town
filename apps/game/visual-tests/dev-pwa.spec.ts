import { expect, test } from "@playwright/test";

test("development mode does not register a service worker @pwa", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("#new-game-menu")).toBeVisible({ timeout: 30_000 });
  expect(
    await page.evaluate(
      async () => (await navigator.serviceWorker.getRegistrations()).length,
    ),
  ).toBe(0);
  await expect(page.locator(".pwa-panel")).toHaveCount(0);
});
