import { expect, test } from "@playwright/test";

const mainModule = /\/(?:src\/main\.ts|assets\/main-[^/]+\.js)(?:\?.*)?$/;

test("shows the startup screen until the planet menu is ready @ui", async ({
  page,
}, testInfo) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(mainModule, async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  const startup = page.locator("#startup");
  await expect(startup).toBeVisible();
  await expect(startup.getByText("Loading assets…")).toBeVisible();
  await expect(startup.getByRole("progressbar")).not.toHaveAttribute(
    "aria-valuenow",
  );
  await expect(startup.getByText(/install the game/i)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("startup.png") });
  release();
  await expect(startup).toHaveCount(0, { timeout: 60_000 });
  await expect(page.locator(".city-planet-menu__canvas")).toBeVisible();
  await expect(page.locator("#new-game-menu")).toBeVisible();
});

test.describe("Russian installed app", () => {
  test.use({ locale: "ru-RU" });
  test("localizes loading and hides the install hint @ui", async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "standalone", { value: true });
    });
    await page.route(mainModule, async (route) => {
      await gate;
      await route.abort();
    });
    await page.goto("/", { waitUntil: "commit" });
    await expect(page.locator("#startup-message")).toHaveText(
      "Загрузка ресурсов…",
    );
    await expect(page.locator("#startup-hint")).toBeHidden();
    release();
    await expect(page.locator("#startup")).toHaveAttribute("role", "alert");
    await expect(page.locator("#startup-message")).toContainText(
      "Не удалось загрузить игру",
    );
    await expect(page.locator("#startup-hint")).toBeHidden();
    await expect(page.getByRole("button", { name: "Повторить" })).toBeVisible();
    await expect(page.locator("#startup-progress")).toHaveCount(0);
  });
});
