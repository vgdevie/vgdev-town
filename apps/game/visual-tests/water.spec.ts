import { expect, test, type Page } from "@playwright/test";
import { waitForNextRenderedFrame } from "./render-helpers";

test.setTimeout(150_000);
const sceneReady = { timeout: 60_000 };

async function expectAnimation(page: Page): Promise<void> {
  const first = await page.screenshot();
  await expect
    .poll(async () => first.equals(await page.screenshot()), {
      intervals: [250, 400, 700],
      timeout: 20000,
    })
    .toBe(false);
}

for (const scene of [
  "water_river_3drops",
  "water_depths",
  "water_slope_seam",
]) {
  test(`${scene} visual regression @water`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`/?test=${scene}`);
    await expect(page.locator("#app")).toHaveAttribute(
      "data-test-ready",
      "true",
      sceneReady,
    );
    await expect(page.locator(".game-canvas")).toHaveScreenshot(
      `${scene}.png`,
      {
        animations: "disabled",
        threshold: 0,
        maxDiffPixels: 0,
        timeout: 20000,
      },
    );
    expect(errors).toEqual([]);
  });
}

test("phone preview animates the water @water", async ({ page }) => {
  await page.goto("/?preview=water");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    sceneReady,
  );
  await expectAnimation(page);
});

test("calm water stays still while slope flow cycles @water", async ({
  page,
}) => {
  await page.goto("/?preview=water_depths");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    sceneReady,
  );
  const calm = await page.screenshot();
  for (let frame = 0; frame < 12; frame++) {
    await waitForNextRenderedFrame(page);
    expect(calm.equals(await page.screenshot())).toBe(true);
  }
  await page.goto("/?preview=water_slope_seam");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    sceneReady,
  );
  await expectAnimation(page);
});
