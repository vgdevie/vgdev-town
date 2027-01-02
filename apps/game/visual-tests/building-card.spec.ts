import { enableDeveloperTools } from "./render-helpers";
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
async function openCity(page: Page, prepare = false) {
  await enableDeveloperTools(page);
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
  await page.evaluate(
    ({ houses, prepare }) => {
      const layer = Reflect.get(window, "cardLayer");
      const client = Reflect.get(window, "cardClient");
      const target = layer.scene.activeCamera.target;
      const tile = [
        Math.floor((target.x + layer.originX) / 10),
        Math.floor((target.z + layer.originZ) / 10),
      ];
      Reflect.set(window, "cardTile", tile);
      if (prepare) {
        const [x, z] = tile;
        client.sendCommand({
          t: "terrain.edit",
          op: "flatten",
          area: { kind: "area", min: [x - 6, z - 2], max: [x + 7, z + 4] },
          amount: 1,
          sharp: true,
        });
        client.sendCommand({
          t: "road.build",
          path: Array.from({ length: 14 }, (_, i) => [x - 6 + i, z - 1]),
          profile: "street",
          heightMode: "follow",
          level: 0,
        });
      }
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
    },
    { houses, prepare },
  );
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
    const strip = (await page.locator(".traffic-debug__bar").boundingBox())!;
    const demand = (await page.locator(".city-demand").boundingBox())!;
    expect(demand.y + demand.height).toBeLessThanOrEqual(strip.y);
    const box = (await card.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(strip.y);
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
    const layerBox = (await legend.boundingBox())!;
    expect(layerBox.y + layerBox.height).toBeLessThanOrEqual(strip.y);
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

test("population cards open five layers and return to the source @buildings @ui", async ({
  page,
}, info) => {
  test.setTimeout(150000);
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...rest) {
      if (message.t === "world.init" && message.source?.kind === "generated") {
        Reflect.set(
          window,
          "cardInit",
          structuredClone({ source: message.source, bounds: message.bounds }),
        );
      }
      return Reflect.apply(post, this, [message, ...rest]);
    };
  });
  await openCity(page, true);
  await page.evaluate(async () => {
    const client = Reflect.get(window, "cardClient");
    const [x, z] = Reflect.get(window, "cardTile");
    const add = (asset: string, offset: number, width: number, depth: number) =>
      client.sendCommand({
        t: "building.place",
        assetId: "core:building/" + asset,
        size: [width, depth],
        origin: [x + offset, z],
        rotation: 0,
        terrace: "none",
      });
    add("residential_12_r01_2x2", -5, 2, 2);
    add("commercial_center_small", 0, 2, 2);
    add("senior_school_c49", 4, 3, 3);
    for (const i of [-5, 0, 4]) {
      const response = await client.getBuilding([x + i, z]);
      if (!response.building) throw Error("missing " + i + " at " + [x, z]);
    }
  });
  await expect(page.locator("#app")).toHaveAttribute(
    "data-rendered-buildings",
    "5",
    { timeout: 30000 },
  );
  // Restore a pre-population save: real WASM applies legacy occupancy, with no
  // editor time spent waiting for an empty neighbourhood to fill.
  await page.evaluate(async () => {
    const client = Reflect.get(window, "cardClient");
    const city = await client.exportWorld();
    const init = Reflect.get(window, "cardInit");
    init.source.savedChunks = city.chunks;
    delete init.source.growth.cityState;
    await client.initializeWorld(init);
    client.sendCommand({
      t: "chunks.want",
      list: city.chunks.map(({ cx, cz }: { cx: number; cz: number }) => [
        cx,
        cz,
        0,
      ]),
    });
    client.onLayerData(
      (data: { layerId: string; chunks: { buildings?: ArrayBuffer }[] }) => {
        if (
          data.chunks.some(
            (chunk) =>
              chunk.buildings &&
              new Int32Array(chunk.buildings).some(
                (v, i) => i % 3 === 2 && v > 0,
              ),
          )
        ) {
          Reflect.set(window, "coloredLayer", data.layerId);
        }
      },
    );
  });
  const card = page.locator(".building-card");
  const row = (id: string) => card.locator('[data-row="' + id + '"]');
  const legend = page.locator(".layers__card");
  const capture = async (id: string) => {
    await expect(legend).toHaveAttribute("data-layer-id", id);
    await expect(legend.locator(".layers__value").first()).toHaveText(
      /^\d+%?$/,
      { timeout: 15000 },
    );
    if (id !== "higher-education")
      await expect
        .poll(() => page.evaluate(() => Reflect.get(window, "coloredLayer")))
        .toBe(id);
    await page.waitForTimeout(800);
    await page.screenshot({ path: info.outputPath(id + ".png") });
    await legend.locator(".layers__close").click();
  };
  await tapHouse(page, -5);
  await expect(row("residents")).toContainText("/ 57", { timeout: 15000 });
  for (const [name, id] of [
    ["residents", "income"],
    ["education", "education"],
    ["satisfaction", "satisfaction"],
  ]) {
    await row(name).click();
    await expect(card.locator(".building-card__body")).toBeHidden();
    await capture(id);
    await expect(row(name)).toBeVisible();
  }
  await card.getByRole("button", { name: "Close" }).click();
  await tapHouse(page, 0);
  await expect(row("jobs")).toContainText("/ 20", { timeout: 15000 });
  await card.getByRole("button", { name: "Close" }).click();
  await tapHouse(page, 4);
  await expect(row("students")).toContainText("/ ", { timeout: 15000 });
  await row("waiting").click();
  await capture("schools");
  await expect(row("waiting")).toBeVisible();
  await card.getByRole("button", { name: "Close" }).click();
  await page.locator(".layers__toggle").click();
  await page.locator('.layers__item[data-layer-id="higher-education"]').click();
  await capture("higher-education");
});

test("town WAV loops once and card refresh does not replay a tap @ui @buildings", async ({
  page,
}) => {
  test.slow();
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/town-audio/"))
      requests.push(request.url().split("/town-audio/")[1]);
  });
  await page.addInitScript(() => {
    const starts: boolean[] = [];
    Reflect.set(window, "townStarts", starts);
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      starts.push(this.loop);
      return start.apply(this, args);
    };
  });
  await openCity(page);
  await expect.poll(() => requests).toContain("loops/city.wav");
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "townStarts")))
    .toContain(true);
  const taps = () =>
    page.evaluate(
      () =>
        (Reflect.get(window, "townStarts") as boolean[]).filter((loop) => !loop)
          .length,
    );
  const before = await taps();
  await tapHouse(page, houses[0].offset);
  await expect(page.locator(".building-card")).toBeVisible();
  await expect.poll(() => requests).toContain("select/residential.wav");
  await expect.poll(taps).toBe(before + 1);
  await page.waitForTimeout(1500);
  expect(await taps()).toBe(before + 1);
  expect(
    requests.filter((path) => path === "select/residential.wav"),
  ).toHaveLength(1);
  expect(requests.filter((path) => path === "loops/city.wav")).toHaveLength(1);
});
