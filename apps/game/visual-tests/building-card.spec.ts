import { expect, test, type Page } from "@playwright/test";

const orientations = {
  portrait: { width: 412, height: 860 },
  landscape: { width: 860, height: 412 },
};

const houses = [
  { assetId: "core:building/01_quince", name: "Quince", offset: -2 },
  { assetId: "core:building/02_pear", name: "Pear", offset: 2 },
];

/** A real city with two houses placed by hand around the centre of the view. */
async function openCity(page: Page) {
  await page.goto("/?map=128&preset=plain&seed=0&trees=0");
  await expect(
    page.getByRole("button", { name: "Tools", exact: true }),
  ).toBeVisible({ timeout: 60000 });
  await expect(page.locator(".world-loading")).toBeHidden({ timeout: 60000 });
  await page.evaluate(async () => {
    const { BuildingLayer } = await import("/src/render/building-layer.ts");
    const { SimulationClient } =
      await import("/src/bridge/simulation-client.ts");
    const setViewHeight = BuildingLayer.prototype.setViewHeight;
    BuildingLayer.prototype.setViewHeight = function (...args) {
      Reflect.set(window, "cardLayer", this);
      BuildingLayer.prototype.setViewHeight = setViewHeight;
      return setViewHeight.apply(this, args);
    };
    const sendCommand = SimulationClient.prototype.sendCommand;
    SimulationClient.prototype.sendCommand = function (command) {
      Reflect.set(window, "cardClient", this);
      return sendCommand.call(this, command);
    };
  });
  // Any command hands over the client.
  await page.getByRole("button", { name: "Pause time" }).click();
  await page.waitForFunction(
    () => Reflect.has(window, "cardLayer") && Reflect.has(window, "cardClient"),
  );
  await page.evaluate((houses) => {
    const layer = Reflect.get(window, "cardLayer");
    const client = Reflect.get(window, "cardClient");
    const target = layer.scene.activeCamera.target;
    const tile = [
      Math.floor((target.x + layer.originX) / 10),
      Math.floor((target.z + layer.originZ) / 10),
    ];
    Reflect.set(window, "cardTile", tile);
    for (const { assetId, offset } of houses) {
      client.sendCommand({
        t: "building.place",
        assetId,
        size: [1, 1],
        origin: [tile[0] + offset, tile[1]],
        rotation: 0,
        terrace: "none",
      });
    }
  }, houses);
  await expect(page.locator("#app")).toHaveAttribute(
    "data-rendered-buildings",
    "2",
    { timeout: 30000 },
  );
}

/** Screen point of the middle of a placed house. */
function houseOnScreen(page: Page, offset: number) {
  return page.evaluate((offset) => {
    const layer = Reflect.get(window, "cardLayer");
    const tile = Reflect.get(window, "cardTile") as number[];
    const bounds = layer.buildingBounds(tile[0] + offset, tile[1]);
    const centre = bounds.min.add(bounds.max).scale(0.5);
    const point = centre.constructor.TransformCoordinates(
      centre,
      layer.scene.getTransformMatrix(),
    );
    const canvas = document.querySelector("canvas.game-canvas")!;
    const view = canvas.getBoundingClientRect();
    return {
      x: view.left + ((point.x + 1) / 2) * view.width,
      y: view.top + ((1 - point.y) / 2) * view.height,
    };
  }, offset);
}

/** Taps a house once the camera has stopped moving it. */
async function tapHouse(page: Page, offset: number) {
  let last = await houseOnScreen(page, offset);
  await expect
    .poll(async () => {
      await page.waitForTimeout(300);
      const next = await houseOnScreen(page, offset);
      const moved = Math.hypot(next.x - last.x, next.y - last.y);
      last = next;
      return moved;
    })
    .toBeLessThan(1);
  await page.mouse.click(last.x, last.y);
}

for (const [orientation, viewport] of Object.entries(orientations)) {
  test(`building card opens, switches, demolishes and returns, ${orientation} @ui @buildings`, async ({
    page,
  }, testInfo) => {
    // A real city with a software renderer.
    test.slow();
    await page.setViewportSize(viewport);
    await openCity(page);
    const card = page.locator(".building-card");
    const title = card.locator(".building-card__title");
    const [first, second] = houses;

    await tapHouse(page, first.offset);
    await expect(title).toHaveText(first.name);
    await expect(card.locator('[data-row="origin"]')).toContainText(
      "Placed by hand",
    );
    await expect(card.locator('[data-row="residents-capacity"]')).toContainText(
      "Capacity",
    );
    const box = (await card.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    if (orientation === "portrait") {
      expect(box.height).toBeLessThanOrEqual(viewport.height * 0.45 + 1);
    } else {
      expect(box.width).toBeLessThanOrEqual(viewport.width / 3 + 1);
    }
    await page.screenshot({
      path: testInfo.outputPath(`card-${orientation}.png`),
    });

    await tapHouse(page, second.offset);
    await expect(title).toHaveText(second.name);

    // The layer of a row folds the card until the layer is turned off.
    await card.locator('[data-row="origin"]').click();
    const legend = page.locator(".layers__card");
    await expect(legend).toHaveAttribute("data-layer-id", "zones");
    await expect(card.locator(".building-card__body")).toBeHidden();
    await expect(title).toHaveText(second.name);
    await page.screenshot({
      path: testInfo.outputPath(`layer-${orientation}.png`),
    });
    await legend.getByRole("button", { name: "Turn the layer off" }).click();
    await expect(card.locator(".building-card__body")).toBeVisible();

    await card.getByRole("button", { name: "Close" }).click();
    await expect(card).toBeHidden();

    // A selected tool keeps the card away.
    await tapHouse(page, first.offset);
    await expect(card).toBeVisible();
    await page.getByRole("button", { name: "Tools", exact: true }).click();
    const tools = page.getByRole("dialog", { name: "Tools" });
    await tools.getByRole("button", { name: "Zones", exact: true }).click();
    await tools
      .getByRole("button", {
        name: "Housing · Low · Detached houses",
        exact: true,
      })
      .click();
    await expect(card).toBeHidden();
    await page.getByRole("button", { name: "Cancel tool" }).click();
    await expect(legend).toBeHidden();

    await tapHouse(page, first.offset);
    await card.getByRole("button", { name: "Demolish" }).click();
    await page.locator(".confirm-dialog__accept").click();
    await expect(card).toBeHidden();
    const undo = page.locator(".building-card-undo");
    await expect(undo).toBeVisible();
    await expect(page.locator("#app")).toHaveAttribute(
      "data-rendered-buildings",
      "1",
    );
    await undo.getByRole("button", { name: "Bring back" }).click();
    await expect(undo).toBeHidden();
    await expect(page.locator("#app")).toHaveAttribute(
      "data-rendered-buildings",
      "2",
    );
  });
}
