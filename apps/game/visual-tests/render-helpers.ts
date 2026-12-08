import { expect, type Page } from "@playwright/test";

export async function waitForNextRenderedFrame(page: Page): Promise<void> {
  const app = page.locator("#app");
  await expect(app).toHaveAttribute("data-test-ready", "true");
  const frame = await app.getAttribute("data-render-frame");
  await expect
    .poll(() => app.getAttribute("data-render-frame"), { timeout: 10000 })
    .not.toBe(frame);
}
