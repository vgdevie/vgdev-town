import { expect, test, type Page } from "@playwright/test";

async function release(
  page: Page,
  build: "A" | "B" | "C" | "native",
  wasmFault = "",
) {
  const response = await page.request.post(
    `/__test/release?build=${build}&wasmFault=${wasmFault}`,
  );
  expect(response.status()).toBe(204);
}

async function ready(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await expect(page.locator("#new-game-menu")).toBeAttached();
  if (await page.locator("#new-game-menu").isVisible()) {
    await page.locator("#menu-options").click();
    await page.locator("#new-map").click();
    await page.locator("#create-world").click();
    await enterPreparedCity(page);
  }
  await waitForWorld(page);
}

async function enterPreparedCity(page: Page) {
  const sign = page.locator('#selected-city[data-state="enter"]');
  await expect(sign).toBeEnabled({ timeout: 60_000 });
  await sign.click();
}

async function waitForWorld(page: Page) {
  await expect(page.locator(".debug-overlay")).toHaveAttribute(
    "data-renderer",
    /WebGL2|WebGPU/,
  );
  await expect(page.locator(".world-loading")).toBeHidden({ timeout: 30_000 });
  await expect(page.locator(".city-flight")).toHaveCount(0, {
    timeout: 30_000,
  });
  await expect(page.locator("#app")).toHaveAttribute(
    "data-world-status",
    "ready",
    { timeout: 30_000 },
  );
}

async function resumeSavedCity(page: Page) {
  const sign = page.locator("#selected-city");
  await expect(sign).toHaveAttribute("data-selected-city-id", /\S/);
  await sign.click();
  await enterPreparedCity(page);
  await waitForWorld(page);
}

async function openSettings(page: Page) {
  const navigation = page.locator("#main-menu:visible, #menu-options:visible");
  await expect(navigation).toBeVisible({ timeout: 30_000 });
  if ((await navigation.getAttribute("id")) === "main-menu") {
    page.once("dialog", (dialog) => dialog.accept());
    await navigation.click();
  }
  await page.locator("#menu-options").click();
  await expect(page.locator("#continue-world")).toBeVisible({ timeout: 30000 });
  await page.locator("#settings").click();
  await page.locator(".pwa-panel summary").click();
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(90_000);
  await release(page, "A");
});

test("hosting configuration marks only emitted hashed files immutable @pwa", async ({
  page,
}) => {
  const manifest = await page.request.get("/manifest.webmanifest");
  expect(await manifest.json()).toMatchObject({
    display: "fullscreen",
    display_override: ["fullscreen", "standalone"],
  });
  const response = await page.request.get("/staticwebapp.config.json");
  expect(response.ok()).toBe(true);
  const config: {
    globalHeaders: Record<string, string>;
    routes: { route: string; headers: Record<string, string> }[];
  } = await response.json();
  expect(config.globalHeaders["Cache-Control"]).toBe("no-cache");
  expect(config.routes.length).toBeGreaterThan(0);
  for (const route of config.routes) {
    expect(route.route).toMatch(/^\/assets\/\*\.(js|css|wasm)$/);
    expect(route.headers["Cache-Control"]).toContain("immutable");
  }
  expect(JSON.stringify(config).length).toBeLessThan(20 * 1024);
});

test("update controls are available from the menu before starting a game @pwa", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator("#menu-options").click();
  await page.locator("#settings").click();
  await page.locator(".pwa-panel summary").click();
  await expect(
    page.getByRole("button", { name: "Check for updates" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.locator(".pwa-panel").getByRole("status")).toContainText(
    "up to date",
    { timeout: 30000 },
  );
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.locator("#new-map")).toBeVisible();
});

test("a ready update is announced during play @pwa", async ({ page }) => {
  await ready(page);
  await release(page, "B");
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) throw new Error("Missing service worker registration.");
    await registration.update();
  });
  const notice = page.locator(".pwa-notice");
  await expect(notice).toBeVisible({ timeout: 30000 });
  await expect(notice.getByRole("status")).toContainText("new version");
  await expect(
    notice.getByRole("button", { name: "Update app" }),
  ).toBeVisible();
  await openSettings(page);
  await expect(page.locator(".pwa-panel").getByRole("status")).toContainText(
    "new version",
  );
});

test("A remains active until confirmation; other clients block activation @pwa", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  let navigations = 0;
  const workerLogs: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations++;
  });
  page.on("console", (message) => {
    if (message.text().includes("Simulation Worker build:"))
      workerLogs.push(message.text());
  });
  await ready(page);
  await expect(page.locator(".pwa-panel")).toBeHidden();
  await expect(page.locator(".pwa-notice")).toBeHidden();
  await openSettings(page);
  const build = page.locator(".pwa-panel details p").first();
  const initial = await build.textContent();
  if (!initial) throw new Error("Missing build ID.");
  const initialId = initial.replace("Build: ", "");
  await expect
    .poll(() => workerLogs.some((line) => line.includes(initialId)))
    .toBe(true);
  await release(page, "B");
  await page.getByRole("button", { name: "Check for updates" }).click();
  const update = page
    .locator(".pwa-panel")
    .getByRole("button", { name: "Update app" });
  await expect(update).toBeVisible({ timeout: 30000 });
  expect(await build.textContent()).toBe(initial);
  page.once("dialog", (dialog) => dialog.dismiss());
  await update.click();
  await expect(update).toBeVisible();
  expect(await build.textContent()).toBe(initial);
  const other = await context.newPage();
  await other.goto("/");
  await other.waitForFunction(
    () => navigator.serviceWorker.controller !== null,
  );
  page.once("dialog", (dialog) => dialog.accept());
  await update.click();
  await expect(page.locator(".pwa-panel").getByRole("status")).toContainText(
    "Close other tabs",
  );
  expect(await build.textContent()).toBe(initial);
  await other.close();
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(update).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await Promise.all([page.waitForURL("/"), update.click()]);
  await expect(build).not.toHaveText(initial, { timeout: 30000 });
  await resumeSavedCity(page);
  const updated = await build.textContent();
  if (!updated) throw new Error("Missing updated build ID.");
  await expect
    .poll(() =>
      workerLogs.some((line) => line.includes(updated.replace("Build: ", ""))),
    )
    .toBe(true);
  expect(navigations).toBe(2);
});

test("native build does not register a service worker @pwa", async ({
  page,
}) => {
  await release(page, "native");
  await page.goto("/");
  await page.locator("#menu-options").click();
  await page.locator("#new-map").click();
  await page.locator("#create-world").click();
  await expect(page.locator(".debug-overlay")).toHaveAttribute(
    "data-renderer",
    /WebGL2|WebGPU/,
  );
  expect(
    await page.evaluate(
      async () => (await navigator.serviceWorker.getRegistrations()).length,
    ),
  ).toBe(0);
  await expect(page.locator(".pwa-panel")).toHaveCount(0);
  expect((await page.request.get("/sw.js")).status()).toBe(404);
});

test("rollback is detected as another distinct build @pwa", async ({
  page,
}) => {
  await ready(page);
  await openSettings(page);
  const build = page.locator(".pwa-panel details p").first();
  const original = await build.textContent();
  await release(page, "B");
  await page.getByRole("button", { name: "Check for updates" }).click();
  const update = page
    .locator(".pwa-panel")
    .getByRole("button", { name: "Update app" });
  await expect(update).toBeVisible({ timeout: 30000 });
  page.once("dialog", (dialog) => dialog.accept());
  await update.click();
  if (!original) throw new Error("Missing initial build ID.");
  await expect(build).not.toHaveText(original, { timeout: 30000 });
  const second = await build.textContent();
  await release(page, "C");
  await openSettings(page);
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(update).toBeVisible({ timeout: 30000 });
  page.once("dialog", (dialog) => dialog.accept());
  await update.click();
  if (!second) throw new Error("Missing second build ID.");
  await expect(build).not.toHaveText(second, { timeout: 30000 });
});

test("cached shell and WASM start offline @pwa", async ({ page, context }) => {
  test.setTimeout(90_000);
  await ready(page);
  const missing = await page.evaluate(
    async () => (await fetch("/chunks/not-found")).status,
  );
  expect(missing).toBe(404);
  await context.setOffline(true);
  await page.reload();
  await resumeSavedCity(page);
  await openSettings(page);
  await expect(page.locator(".pwa-panel").getByRole("status")).toContainText(
    "Offline",
  );
  await release(page, "B");
  await context.setOffline(false);
  await expect(
    page.locator(".pwa-panel").getByRole("button", { name: "Update app" }),
  ).toBeVisible({
    timeout: 30000,
  });
});

test("water preview loads from an installed PWA while offline @pwa", async ({
  page,
  context,
}) => {
  test.setTimeout(90000);
  await ready(page);
  await context.setOffline(true);
  await page.goto("/?preview=water");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    {
      timeout: 20000,
    },
  );
  const first = await page.screenshot();
  await expect
    .poll(async () => first.equals(await page.screenshot()), {
      intervals: [250, 400, 700],
      timeout: 20000,
    })
    .toBe(false);
});

test("incomplete new WASM precache leaves the old app usable @pwa", async ({
  page,
}) => {
  await ready(page);
  await openSettings(page);
  const initial = await page
    .locator(".pwa-panel details p")
    .first()
    .textContent();
  await release(page, "B", "missing");
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.locator(".pwa-panel").getByRole("status")).toContainText(
    "failed",
    {
      timeout: 30000,
      ignoreCase: true,
    },
  );

  expect(await page.locator(".pwa-panel details p").first().textContent()).toBe(
    initial,
  );
  await expect(page.locator(".debug-overlay")).toHaveAttribute(
    "data-renderer",
    /WebGL2|WebGPU/,
  );
});

test("corrupted WASM with a valid MIME type does not replace the old version @pwa", async ({
  page,
}) => {
  await ready(page);
  await openSettings(page);
  const initial = await page
    .locator(".pwa-panel details p")
    .first()
    .textContent();
  await release(page, "B", "corrupt");
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.locator(".pwa-panel").getByRole("status")).toContainText(
    "failed",
    {
      timeout: 30000,
      ignoreCase: true,
    },
  );
  expect(await page.locator(".pwa-panel details p").first().textContent()).toBe(
    initial,
  );
  await expect(page.locator(".debug-overlay")).toHaveAttribute(
    "data-renderer",
    /WebGL2|WebGPU/,
  );
});
