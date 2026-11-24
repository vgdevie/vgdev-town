import { expect, test } from "@playwright/test";

test("development mode does not register a service worker", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".debug-overlay__value").first()).toHaveText(
    /WebGL2|WebGPU/,
  );
  expect(
    await page.evaluate(
      async () => (await navigator.serviceWorker.getRegistrations()).length,
    ),
  ).toBe(0);
  await expect(page.locator(".pwa-panel")).toHaveCount(0);
});
