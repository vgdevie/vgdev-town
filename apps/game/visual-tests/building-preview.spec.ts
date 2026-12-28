import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createPreviewMetadata } from "../../../tools/render-headless/cli.mjs";
import { isBlenderProp, PROP_CATALOG } from "../../../assets/props/catalog.mts";
import { GAME_CONSTANTS } from "../../../packages/shared/constants.ts";

const publicRoot = path.resolve(process.cwd(), "public");
const assetDirectory = path.join(publicRoot, `render-headless-${randomUUID()}`);
const assetUrl = `/${path.basename(assetDirectory)}`;
const fixture = path.resolve(
  process.cwd(),
  "../../tools/building-description/fixtures/valid.json",
);
const { PNG } = createRequire(
  path.resolve(process.cwd(), "../../tools/building-description/cli.mjs"),
)("pngjs");

test.beforeAll(async () => {
  await mkdir(assetDirectory);
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "../../tools/building-description/cli.mjs",
      "build",
      fixture,
      assetDirectory,
    ],
    { cwd: process.cwd(), stdio: "inherit" },
  );
  await writeFile(
    path.join(assetDirectory, "preview.json"),
    JSON.stringify({ roofColors: {}, detailColor: [128, 128, 128] }),
  );
});

test.afterAll(async () => {
  await rm(assetDirectory, { recursive: true, force: true });
});

function referenceFixture() {
  const positions = [-1, 1].map((z) => [-4, -4, z, 4, -4, z, 0, 4, z]);
  const binary = Buffer.alloc(positions.flat().length * 4);
  positions
    .flat()
    .forEach((value, index) => binary.writeFloatLE(value, index * 4));
  const model = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [
      {
        primitives: positions.map((_, index) => ({
          attributes: { POSITION: index },
          material: index,
        })),
      },
    ],
    materials: [
      [1, 0, 0, 1],
      [0, 1, 0, 1],
    ].map((baseColorFactor) => ({
      doubleSided: true,
      pbrMetallicRoughness: { baseColorFactor },
    })),
    buffers: [{ byteLength: binary.length }],
    bufferViews: positions.map((values, index) => ({
      buffer: 0,
      byteOffset: index * values.length * 4,
      byteLength: values.length * 4,
    })),
    accessors: positions.map((values, index) => ({
      bufferView: index,
      componentType: 5126,
      count: 3,
      type: "VEC3",
      min: [-4, -4, values[2]],
      max: [4, 4, values[2]],
    })),
  };
  const json = Buffer.from(JSON.stringify(model));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const glb = Buffer.alloc(20 + jsonLength + 8 + binary.length, " ");
  glb.write("glTF", 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(jsonLength, 12);
  glb.write("JSON", 16);
  json.copy(glb, 20);
  glb.writeUInt32LE(binary.length, 20 + jsonLength);
  glb.writeUInt32LE(0x004e4942, 24 + jsonLength);
  binary.copy(glb, 28 + jsonLength);
  return glb;
}

test("standalone GLB preview maps package north to game north with the same camera @buildings", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await writeFile(
    path.join(assetDirectory, "reference.glb"),
    referenceFixture(),
  );
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const app = page.locator("#app");
  const query = `/?test=building_preview&asset=${encodeURIComponent(assetUrl)}&view=custom&alpha=90&beta=0&viewHeight=20`;
  await page.goto(query);
  await expect(app).toHaveAttribute("data-preview-camera", /^\{/, {
    timeout: 90_000,
  });
  const camera = await app.getAttribute("data-preview-camera");
  await page.goto(`${query}&model=1&flat=1`);
  await expect(app).toHaveAttribute("data-test-ready", "true", {
    timeout: 90_000,
  });
  await expect(app).toHaveAttribute("data-render-frame", /^[1-9]\d*$/);
  expect(await app.getAttribute("data-preview-camera")).toBe(camera);
  const screenshot = PNG.sync.read(
    await page.locator(".game-canvas").screenshot(),
  );
  const center =
    (Math.floor(screenshot.height / 2) * screenshot.width +
      Math.floor(screenshot.width / 2)) *
    4;
  const [red, green, blue] = screenshot.data.subarray(center, center + 3);
  expect(red).toBeGreaterThan(128);
  expect(Math.max(green, blue)).toBeLessThan(32);
  expect(errors).toEqual([]);
});

test("generated building uses the game preview renderer @buildings", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  for (const view of ["iso", "north"]) {
    await page.goto(
      `/?test=building_preview&asset=${encodeURIComponent(assetUrl)}&view=${view}&measure=1`,
    );
    await expect(page.locator("#app")).toHaveAttribute(
      "data-test-ready",
      "true",
      { timeout: 90_000 },
    );
    const screenshot = PNG.sync.read(
      await page.locator(".game-canvas").screenshot(),
    );
    const background = screenshot.data.subarray(0, 3);
    let nonBackgroundPixels = 0;
    let left = screenshot.width;
    let right = -1;
    let top = screenshot.height;
    let bottom = -1;
    for (let offset = 0; offset < screenshot.data.length; offset += 4) {
      if (
        screenshot.data[offset] !== background[0] ||
        screenshot.data[offset + 1] !== background[1] ||
        screenshot.data[offset + 2] !== background[2]
      ) {
        nonBackgroundPixels += 1;
        const pixel = offset / 4;
        const x = pixel % screenshot.width;
        const y = Math.floor(pixel / screenshot.width);
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    expect(nonBackgroundPixels).toBeGreaterThan(
      screenshot.width * screenshot.height * 0.05,
    );
    const aspect = Number(
      await page.locator("#app").getAttribute("data-silhouette-aspect"),
    );
    const width = right - left + 1;
    const height = bottom - top + 1;
    expect(aspect).toBeGreaterThan((width - 2) / (height + 2));
    expect(aspect).toBeLessThan((width + 2) / (height - 2));
  }
  expect(errors).toEqual([]);
});

test("night preview shows only window light with the day camera @buildings", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const query = `/?test=building_preview&asset=${encodeURIComponent(assetUrl)}`;
  const app = page.locator("#app");
  await page.goto(query);
  await expect(app).toHaveAttribute("data-test-ready", "true", {
    timeout: 90_000,
  });
  const camera = await app.getAttribute("data-preview-camera");
  await page.goto(`${query}&emissiveOnly=1`);
  await expect(app).toHaveAttribute("data-test-ready", "true", {
    timeout: 90_000,
  });
  await expect(app).toHaveAttribute("data-render-frame", /^[1-9]\d*$/);
  expect(await app.getAttribute("data-preview-camera")).toBe(camera);
  const { data } = PNG.sync.read(
    await page.locator(".game-canvas").screenshot(),
  );
  let lit = 0;
  let colored = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] !== data[i + 1] || data[i] !== data[i + 2]) colored++;
    if (data[i] > 0) lit++;
  }
  expect(colored).toBe(0);
  expect(lit).toBeGreaterThan(0);
  expect(lit).toBeLessThan((data.length / 4) * 0.15);
});

test("preview renders baked LODs at the requested world-space scale @buildings", async ({
  page,
}) => {
  const { lodViewHeightMeters, lod2ViewHeightMeters } = GAME_CONSTANTS.building;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  async function render(lod: number, height: number) {
    const url = `/?test=building_preview&asset=${encodeURIComponent(assetUrl)}&lod=${lod}&viewHeight=${height}`;
    await page.goto(url);
    await expect(page.locator("#app")).toHaveAttribute(
      "data-render-frame",
      /^[1-9]\d*$/,
      { timeout: 90_000 },
    );
    return PNG.sync.read(await page.locator(".game-canvas").screenshot());
  }
  function width(image: ReturnType<typeof PNG.sync.read>) {
    const background = image.data.subarray(0, 3);
    let left = Infinity;
    let right = -Infinity;
    for (let offset = 0; offset < image.data.length; offset += 4) {
      if (background.equals(image.data.subarray(offset, offset + 3))) continue;
      const x = (offset / 4) % image.width;
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
    return right - left + 1;
  }
  const lod1 = await render(1, lodViewHeightMeters);
  const lod2 = await render(2, lodViewHeightMeters);
  const far = await render(2, lod2ViewHeightMeters);
  expect(width(lod1)).toBeGreaterThan(0);
  expect(lod1.data.equals(lod2.data)).toBe(false);
  expect(width(far)).toBeGreaterThan(0);
  expect(
    Math.abs(
      width(far) - (width(lod2) * lodViewHeightMeters) / lod2ViewHeightMeters,
    ),
  ).toBeLessThanOrEqual(2);
  expect(errors).toEqual([]);
});

async function checkProps(
  page: Page,
  testInfo: TestInfo,
  file: string,
  blender: boolean,
) {
  testInfo.setTimeout(120_000);
  const showcase = path.join(path.dirname(fixture), file);
  const directory = testInfo.outputPath("showcase");
  const url = `/render-headless-${randomUUID()}`;
  await page.setViewportSize({ width: 1200, height: 900 });
  await mkdir(directory, { recursive: true });
  try {
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "../../tools/building-description/cli.mjs",
        "build",
        showcase,
        directory,
      ],
      { cwd: process.cwd(), stdio: "inherit" },
    );
    const value = JSON.parse(await readFile(showcase, "utf8"));
    await createPreviewMetadata({ path: showcase, value }, directory, 1);
    const metadata = JSON.parse(
      await readFile(path.join(directory, "preview.json"), "utf8"),
    );
    expect(
      metadata.props.map(({ asset }: { asset: string }) => asset).sort(),
    ).toEqual(
      PROP_CATALOG.filter((prop) => isBlenderProp(prop) === blender)
        .map(({ id }) => id)
        .sort(),
    );
    if (blender) {
      const steamProps = metadata.props
        .filter(({ asset }: { asset: string }) =>
          asset.startsWith("core:prop/industrial_steam_"),
        )
        .map(
          ({ asset, pos_px }: { asset: string; pos_px: number[] }) =>
            [asset, pos_px] as const,
        );
      expect(
        steamProps.sort(([left], [right]) => left.localeCompare(right)),
      ).toEqual([
        ["core:prop/industrial_steam_heavy", [210, 29, 103]],
        ["core:prop/industrial_steam_high", [160, 37, 110]],
        ["core:prop/industrial_steam_low", [130, 29, 78]],
        ["core:prop/industrial_steam_massive", [228, 29, 103]],
        ["core:prop/industrial_steam_medium", [145, 33, 95]],
      ]);
    }
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    let showProps = false;
    await page.route(`${url}/**`, async (route) => {
      const file = path.posix.basename(new URL(route.request().url()).pathname);
      if (file === "preview.json") {
        await route.fulfill({
          json: showProps ? metadata : { ...metadata, props: [] },
        });
      } else {
        await route.fulfill({ path: path.join(directory, file) });
      }
    });
    const screenshot = async (rotate: number, night = false) => {
      await page.goto(
        `/?test=building_preview&asset=${encodeURIComponent(url)}&rotate=${rotate}${night ? "&emissiveOnly=1" : ""}`,
      );
      const app = page.locator("#app");
      await expect(app).toHaveAttribute("data-test-ready", "true", {
        timeout: 90_000,
      });
      await expect(app).toHaveAttribute("data-render-frame", /^[1-9]\d*$/);
      return page.locator(".game-canvas").screenshot();
    };
    const emptyImage = await screenshot(0);
    await testInfo.attach("empty-lot", {
      body: emptyImage,
      contentType: "image/png",
    });
    const without = PNG.sync.read(emptyImage);
    showProps = true;
    const image = await screenshot(0);
    const withProps = PNG.sync.read(image);
    let changed = 0;
    for (let offset = 0; offset < withProps.data.length; offset += 4) {
      if (
        [0, 1, 2].some(
          (component) =>
            Math.abs(
              withProps.data[offset + component] -
                without.data[offset + component],
            ) > 12,
        )
      )
        changed++;
    }
    await testInfo.attach("prop-catalog", {
      body: image,
      contentType: "image/png",
    });
    expect(changed).toBeGreaterThan(withProps.width * withProps.height * 0.01);
    await testInfo.attach("prop-catalog-reverse", {
      body: await screenshot(180),
      contentType: "image/png",
    });
    if (blender) {
      const night = await screenshot(0, true);
      await testInfo.attach("prop-catalog-night", {
        body: night,
        contentType: "image/png",
      });
      const countRedSpots = (image: ReturnType<typeof PNG.sync.read>) => {
        const redColumns = new Set<number>();
        for (let i = 0; i < image.data.length; i += 4) {
          if (
            image.data[i] > 220 &&
            image.data[i + 1] < 65 &&
            image.data[i + 2] < 90
          )
            redColumns.add((i / 4) % image.width);
        }
        return [...redColumns].filter((x) => !redColumns.has(x - 1)).length;
      };
      expect(countRedSpots(withProps)).toBe(0);
      expect(countRedSpots(PNG.sync.read(night))).toBe(2);
    }
    expect(errors).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("catalog props render from compiled lot metadata @buildings", ({
  page,
}, testInfo) => checkProps(page, testInfo, "prop-showcase.json", false));

test("Blender props render from compiled lot metadata @buildings", ({
  page,
}, testInfo) => checkProps(page, testInfo, "decorative-props.json", true));
