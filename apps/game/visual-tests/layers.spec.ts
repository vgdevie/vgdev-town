import { expect, test, type Page } from "@playwright/test";

const orientations = {
  portrait: { width: 412, height: 860 },
  landscape: { width: 860, height: 412 },
};

async function openCity(page: Page) {
  await page.goto("/?map=128&preset=plain&seed=0&trees=0");
  await expect(
    page.getByRole("button", { name: "Tools", exact: true }),
  ).toBeVisible({ timeout: 60000 });
  await expect(page.locator(".world-loading")).toBeHidden({ timeout: 60000 });
}

/** The centre of the screen stays free for the map. */
async function expectCentreFree(page: Page) {
  const { width, height } = page.viewportSize()!;
  const box = (await page.locator(".layers__card").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
  expect(box.x + box.width < width / 2 || box.y > height / 2).toBe(true);
}

for (const [orientation, viewport] of Object.entries(orientations)) {
  test(`layers open from the list, switch and close, ${orientation} @ui`, async ({
    page,
  }) => {
    // A real city with a software renderer.
    test.slow();
    await page.setViewportSize(viewport);
    await openCity(page);
    const toggle = page.getByRole("button", { name: "Layers", exact: true });
    const list = page.getByRole("dialog", { name: "Layers" });
    const card = page.locator(".layers__card");
    await expect(card).toBeHidden();

    await toggle.click();
    await expect(list.getByRole("heading", { name: "City" })).toBeVisible();
    await expect(list.locator(".layers__item")).toHaveCount(2);
    await toggle.click();
    await expect(list).toBeHidden();

    await toggle.click();
    await list.getByRole("button", { name: "Zones" }).click();
    await expect(list).toBeHidden();
    await expect(card).toHaveAttribute("data-layer-id", "zones");
    await expect(card.locator(".layers__class")).toHaveCount(6);
    await expect(card.locator(".layers__value").first()).toHaveText("0");
    await expectCentreFree(page);

    await card.getByRole("button", { name: "Change layer" }).click();
    await list.getByRole("button", { name: "Traffic" }).click();
    await expect(card).toHaveAttribute("data-layer-id", "traffic");
    await expect(card.locator(".layers__step")).toHaveCount(5);
    await expect(card.locator(".layers__value").first()).toHaveText(/^\d+%$/);
    await expectCentreFree(page);

    // The expanded mini-map draws the same layer.
    const miniMap = page.getByRole("button", { name: "Mini-map", exact: true });
    await miniMap.click();
    await expect(page.locator(".mini-map__canvas")).toBeVisible();
    await miniMap.click();

    await card.getByRole("button", { name: "Turn the layer off" }).click();
    await expect(card).toBeHidden();
  });

  test(`the zone tool opens the zone layer and restores, ${orientation} @ui`, async ({
    page,
  }) => {
    // Two loads of a real city.
    test.slow();
    await page.setViewportSize(viewport);
    await openCity(page);
    const card = page.locator(".layers__card");
    const tools = page.getByRole("dialog", { name: "Tools" });
    const pickZone = async () => {
      await page.getByRole("button", { name: "Tools", exact: true }).click();
      await tools.getByRole("button", { name: "Zones", exact: true }).click();
      await tools
        .getByRole("button", {
          name: "Housing · Low · Detached houses",
          exact: true,
        })
        .click();
    };
    const cancel = page.getByRole("button", { name: "Cancel tool" });

    await pickZone();
    await expect(card).toHaveAttribute("data-layer-id", "zones");
    await expectCentreFree(page);
    await cancel.click();
    await expect(card).toBeHidden();

    await pickZone();
    await card
      .getByRole("checkbox", { name: "Open with the zone tool" })
      .click();
    await cancel.click();
    await expect(card).toBeHidden();
    // The choice is remembered.
    await openCity(page);
    await pickZone();
    await expect(page.locator(".build-tools")).toHaveAttribute(
      "data-current-tool",
      "zone-residential-low",
    );
    await expect(card).toBeHidden();
  });
}
