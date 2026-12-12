import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";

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
      `/?test=building_preview&asset=${encodeURIComponent(assetUrl)}&view=${view}`,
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
    for (let offset = 0; offset < screenshot.data.length; offset += 4) {
      if (
        screenshot.data[offset] !== background[0] ||
        screenshot.data[offset + 1] !== background[1] ||
        screenshot.data[offset + 2] !== background[2]
      ) {
        nonBackgroundPixels += 1;
      }
    }
    expect(nonBackgroundPixels).toBeGreaterThan(
      screenshot.width * screenshot.height * 0.05,
    );
  }
  expect(errors).toEqual([]);
});
