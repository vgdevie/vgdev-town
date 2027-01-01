/** Construction of new buildings: start, middle and end of the animation. */
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 720 } });

for (const [name, time, constructions] of [
  ["start", 0.15, 3],
  ["middle", 0.55, 3],
  ["finished", 2, 0],
] as const) {
  test(`building construction ${name} @buildings`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.goto(`/?test=building_construction&time=${time}`);
    const app = page.locator("#app");
    await expect(app).toHaveAttribute("data-test-ready", "true", {
      timeout: 60_000,
    });
    await expect(app).toHaveAttribute(
      "data-constructions",
      String(constructions),
    );
    await expect(page.locator(".game-canvas")).toHaveScreenshot(
      `building-construction-${name}.png`,
    );
    expect(errors).toEqual([]);
  });
}
