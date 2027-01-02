import { expect, test } from "@playwright/test";
import { enterPreparedCity } from "./render-helpers";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  locale: "en-US",
});
test.setTimeout(120000);

test("inspection is silent, the panel resets, and the eyedropper selects a built road @ui", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "vgdev.graphics-settings",
      JSON.stringify({ developerTools: false }),
    ),
  );
  await page.goto("/?map=128&preset=plain&seed=0&trees=0");
  await expect(page.locator(".world-loading")).toBeHidden({ timeout: 60000 });
  await page.touchscreen.tap(195, 600);
  await expect(page.locator(".game-error")).toBeHidden();
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Tools" });
  await panel.getByRole("button", { name: "Roads", exact: true }).click();
  await panel.getByRole("button", { name: "Street", exact: true }).click();
  await page.touchscreen.tap(195, 600);
  await expect(page.locator('[data-row="road-end-level"]')).toBeVisible();
  await page.touchscreen.tap(195, 550);
  await expect(page.locator('[data-row="road-start-level"]')).toBeVisible();
  await page.getByRole("button", { name: "Cancel tool", exact: true }).click();
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await expect(panel.getByRole("navigation")).toHaveText("Tools");
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page
    .locator('.build-tools__quick-tool[aria-label="Eyedropper"]')
    .click();
  await page.touchscreen.tap(195, 575);
  await expect(page.locator(".build-tools")).toHaveAttribute(
    "data-current-tool",
    "street",
  );
  await expect(page.locator(".game-error")).toBeHidden();
  await expect(page.locator(".debug-overlay__metric")).toHaveCount(1);
  const fps = page.locator(".debug-overlay");
  await expect(fps).toHaveText(/FPS\d+$/);
  const box = await fps.boundingBox();
  expect(box && Math.abs(box.x + box.width / 2 - 195)).toBeLessThan(1);
  expect(
    await fps.evaluate((element) => getComputedStyle(element).backgroundColor),
  ).toBe("rgba(0, 0, 0, 0)");
});

test("WebGL context loss restores the world without a menu round-trip @ui", async ({
  page,
}) => {
  await page.goto("/?map=128&preset=plain&seed=0&trees=0");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-world-status",
    "ready",
    { timeout: 60000 },
  );
  await page.evaluate(async () => {
    const canvas = document.querySelector("canvas");
    const gl = canvas?.getContext("webgl2");
    const extension = gl?.getExtension("WEBGL_lose_context");
    if (!canvas || !extension)
      throw new Error("Context-loss test requires WebGL2.");
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Context did not restore.")),
        15000,
      );
      canvas.addEventListener(
        "webglcontextrestored",
        () => {
          clearTimeout(timeout);
          resolve();
        },
        { once: true },
      );
      canvas.addEventListener(
        "webglcontextlost",
        () => {
          setTimeout(() => extension.restoreContext(), 100);
        },
        { once: true },
      );
      extension.loseContext();
    });
  });
  await expect(page.locator("#new-game-menu")).toBeHidden();
  await expect(page.locator("#app")).toHaveAttribute(
    "data-world-status",
    "ready",
  );
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Tools" })
    .getByRole("button", { name: "Roads", exact: true })
    .click();
  await page.getByRole("button", { name: "Highway", exact: true }).click();
  await page.touchscreen.tap(195, 600);
  await expect(page.locator('[data-row="road-end-level"]')).toBeVisible();
  await expect(page.locator(".road-ruler__distance").first()).toBeAttached();
  await expect(page.locator(".game-error")).toBeHidden();
});

for (const loseSimulation of [false, true]) {
  test(`a lost context is replaced using ${loseSimulation ? "the last autosave" : "the live world"} @ui`, async ({
    page,
  }) => {
    if (loseSimulation) {
      await page.addInitScript(() => {
        const NativeWorker = window.Worker;
        window.Worker = class extends NativeWorker {
          constructor(url: string | URL, options?: WorkerOptions) {
            super(url, options);
            if (options?.name === "sim-worker") {
              window.addEventListener(
                "test-simulation-loss",
                () => {
                  this.dispatchEvent(
                    new ErrorEvent("error", {
                      message: "Simulated OS worker eviction.",
                    }),
                  );
                },
                { once: true },
              );
            }
          }
        };
      });
    }
    await page.goto("/?map=128&preset=plain&seed=0&trees=0");
    await expect(page.locator(".world-loading")).toBeHidden({ timeout: 60000 });
    await page.getByRole("button", { name: "Tools", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Tools" });
    await panel.getByRole("button", { name: "Roads", exact: true }).click();
    await panel.getByRole("button", { name: "Street", exact: true }).click();
    await page.touchscreen.tap(195, 600);
    await expect(page.locator('[data-row="road-end-level"]')).toBeVisible();
    await page.touchscreen.tap(195, 550);
    await expect(page.locator('[data-row="road-start-level"]')).toBeVisible();
    if (loseSimulation) {
      await page.locator("#main-menu").click();
      await page.locator(".pause-menu__main-menu").click();
      const sign = page.locator("#selected-city");
      await expect(sign).toHaveAttribute("data-state", /^(load|enter)$/, {
        timeout: 30_000,
      });
      if ((await sign.getAttribute("data-state")) === "load")
        await sign.click();
      await enterPreparedCity(page);
      await page.evaluate(() =>
        window.dispatchEvent(new Event("test-simulation-loss")),
      );
    }
    const previousCanvas = await page.locator(".game-canvas").elementHandle();
    await page.evaluate(() => {
      const extension = document
        .querySelector("canvas")
        ?.getContext("webgl2")
        ?.getExtension("WEBGL_lose_context");
      if (!extension) throw new Error("Context-loss test requires WebGL2.");
      extension.loseContext();
    });
    if (loseSimulation) {
      await expect(page.getByRole("alert")).toHaveText(
        "World restored from the last autosave.",
        { timeout: 60_000 },
      );
    }
    await expect
      .poll(() => previousCanvas?.evaluate((element) => element.isConnected), {
        timeout: 30000,
      })
      .toBe(false);
    await expect(page.locator(".world-loading")).toBeHidden({ timeout: 60000 });
    await expect(page.locator("#app")).toHaveAttribute(
      "data-world-status",
      "ready",
    );
    await page.getByRole("button", { name: "Tools", exact: true }).click();
    await page.getByRole("button", { name: "Tools", exact: true }).click();
    await page
      .locator('.build-tools__quick-tool[aria-label="Eyedropper"]')
      .click();
    await page.touchscreen.tap(195, 575);
    await expect(page.locator(".build-tools")).toHaveAttribute(
      "data-current-tool",
      "street",
    );
  });
}
