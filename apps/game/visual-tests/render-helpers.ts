import { expect, type Page } from "@playwright/test";

export async function waitForNextRenderedFrame(page: Page): Promise<void> {
  const app = page.locator("#app");
  await expect(app).toHaveAttribute("data-test-ready", "true");
  const frame = await app.getAttribute("data-render-frame");
  await expect
    .poll(() => app.getAttribute("data-render-frame"), { timeout: 10000 })
    .not.toBe(frame);
}

/** Waits for the background-prepared city and enters it through the menu sign. */
export async function enterPreparedCity(page: Page): Promise<void> {
  const sign = page.locator('#selected-city[data-state="enter"]');
  await expect(sign).toBeEnabled({ timeout: 90_000 });
  await sign.click();
  await expect(page.locator("#app")).not.toHaveAttribute("data-screen", /.*/, {
    timeout: 30_000,
  });
  await expect(page.locator(".city-flight")).toHaveCount(0, {
    timeout: 30_000,
  });
}

/** Exercise developer UI in production previews as well as Vite dev builds. */
export async function enableDeveloperTools(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (!localStorage.getItem("vgdev.graphics-settings"))
      localStorage.setItem(
        "vgdev.graphics-settings",
        JSON.stringify({ developerTools: true }),
      );
  });
}
