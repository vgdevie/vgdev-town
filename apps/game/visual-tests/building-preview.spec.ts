import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createPreviewMetadata } from "../../../tools/render-headless/cli.mjs";
import { PROP_CATALOG } from "../../../assets/props/catalog.mts";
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

test("catalog props render from compiled lot metadata @buildings", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const showcase = path.join(path.dirname(fixture), "prop-showcase.json");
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
    ).toEqual(PROP_CATALOG.map(({ id }) => id).sort());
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
    const screenshot = async (rotate: number) => {
      await page.goto(
        `/?test=building_preview&asset=${encodeURIComponent(url)}&rotate=${rotate}`,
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
    expect(errors).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
