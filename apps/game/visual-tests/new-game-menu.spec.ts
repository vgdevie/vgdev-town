import { expect, test } from "@playwright/test";

test("new game menu renders and validates seed", async ({ page }) => {
  await page.goto("/");

  const menu = page.locator("#new-game-menu");
  await expect(menu).toBeVisible();
  await expect(page.locator("#seed-input")).toHaveValue("0");
  await expect(page.locator("#map-size")).toBeVisible();
  await expect(page.locator('input[name="preset"]')).toHaveCount(4);
  await expect(
    page.locator('input[name="preset"][value="mountains"]'),
  ).toHaveCount(0);

  await page.locator("#seed-input").fill("-1");
  await page.locator("#create-world").click();
  await expect(page.locator("#seed-error")).toBeVisible();

  await page.screenshot({
    path: "test-results/new-game-menu.png",
    fullPage: true,
  });
});

test("phone menu fits the viewport and prevents pinch zoom", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto("/");
  const menu = page.locator("#new-game-menu");
  await expect(menu).toBeVisible();
  const panel = page.locator(".new-game-menu__panel");
  const rect = await panel.boundingBox();
  expect(rect).not.toBeNull();
  expect(rect!.x).toBeGreaterThanOrEqual(0);
  expect(rect!.x + rect!.width).toBeLessThanOrEqual(360);
  await expect(page.locator("#map-size option")).toHaveText([
    "128×128",
    "256×256",
    "512×512",
    "1024×1024",
  ]);
  expect(
    await menu.evaluate((element) => {
      const event = new TouchEvent("touchmove", {
        cancelable: true,
        touches: [
          new Touch({ identifier: 1, target: element }),
          new Touch({ identifier: 2, target: element }),
        ],
      });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  ).toBe(true);
});

for (const size of [256, 512]) {
  test(`creates a ${size} map and navigates using the mini-map`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      const original = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...args) {
        if (message?.t === "world.init") {
          Object.assign(window, { recordedWorldInit: message });
        }
        return original.call(this, message, ...args);
      };
    });
    await page.goto("/");
    await page.locator("#map-size").selectOption(String(size));
    await page.locator("#seed-input").fill("42");
    await page.locator('input[name="preset"][value="plain"]').check();
    await page.locator("#create-world").click();
    await expect(page.locator(".world-loading")).toBeVisible();
    await expect(page.locator(".world-loading")).toBeHidden({
      timeout: 90_000,
    });
    const init = await page.evaluate(
      () =>
        (window as unknown as { recordedWorldInit: unknown }).recordedWorldInit,
    );
    expect(init).toMatchObject({
      bounds: {
        minX: -size / 2,
        minZ: -size / 2,
        maxX: size / 2 - 1,
        maxZ: size / 2 - 1,
      },
      source: { seed: "42", preset: "plain" },
    });
    await page.locator(".mini-map__toggle").click();
    const marker = page.locator(".mini-map__camera");
    const before = await marker.getAttribute("style");
    await page
      .locator(".mini-map__viewport")
      .click({ position: { x: 10, y: 10 } });
    await expect.poll(() => marker.getAttribute("style")).not.toBe(before);
    const afterClick = await marker.getAttribute("style");
    await page.locator(".mini-map__viewport").press("ArrowRight");
    await expect.poll(() => marker.getAttribute("style")).not.toBe(afterClick);
  });
}
