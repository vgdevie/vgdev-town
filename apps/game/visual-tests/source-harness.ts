import type { Page } from "@playwright/test";

export async function openSourceHarness(page: Page): Promise<void> {
  await page.route("**/src/main.ts*", (route) =>
    route.fulfill({ contentType: "application/javascript", body: "" }),
  );
  await page.goto("/");
  await page.locator("#startup").evaluate((screen) => screen.remove());
}
