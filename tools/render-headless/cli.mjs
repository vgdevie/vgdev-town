#!/usr/bin/env node
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { testPort } from "../testing/test-ports.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const gameRoot = path.join(root, "apps", "game");
const publicRoot = path.join(gameRoot, "public");
const requireFromGame = createRequire(path.join(gameRoot, "package.json"));
const { PNG } = createRequire(
  path.join(root, "tools", "building-description", "cli.mjs"),
)("pngjs");
const DEFAULT_VIEWS = ["iso", "north", "east", "south", "west", "top"];
const SUPPORTED_VIEWS = new Set(DEFAULT_VIEWS);
const DEFAULT_SEED = 1;

export function parseRenderArguments(args) {
  if (args[0] !== "views") {
    throw new Error(
      "Usage: render views <description.json> [--output-dir <directory> | --png <file>] [--views <list> | --camera <alpha,beta>] [--rotate 0|90|180|270] [--seed <uint32>]",
    );
  }
  const descriptionFile = args[1];
  if (!descriptionFile || descriptionFile.startsWith("--")) {
    throw new Error("A building description file is required.");
  }
  let outputDirectory;
  let outputFile;
  let views;
  let customCamera;
  let rotation;
  let seed;
  for (let index = 2; index < args.length; index += 1) {
    const option = args[index];
    const value = args[index + 1];
    if (option === "--rotate" && !value) {
      throw new Error("Expected a value after --rotate.");
    }
    if (!value || value.startsWith("--")) {
      throw new Error(`Expected a value after ${option}.`);
    }
    if (option === "--output-dir" && outputDirectory === undefined) {
      outputDirectory = value;
    } else if (option === "--png" && outputFile === undefined) {
      outputFile = value;
    } else if (option === "--views" && views === undefined) {
      views = value.split(",");
      if (
        views.length === 0 ||
        views.some((view) => !SUPPORTED_VIEWS.has(view)) ||
        new Set(views).size !== views.length
      ) {
        throw new Error(
          `--views must be a comma-separated list from: ${DEFAULT_VIEWS.join(", ")}.`,
        );
      }
    } else if (option === "--camera" && customCamera === undefined) {
      const components = value.split(",").map(Number);
      if (
        components.length !== 2 ||
        components.some((component) => !Number.isFinite(component))
      ) {
        throw new Error("--camera must contain alpha,beta in degrees.");
      }
      if (components[1] < 0 || components[1] > 90) {
        throw new Error("Camera beta must be between 0 and 90 degrees.");
      }
      customCamera = { alpha: components[0], beta: components[1] };
    } else if (option === "--rotate" && rotation === undefined) {
      if (!["0", "90", "180", "270"].includes(value)) {
        throw new Error("--rotate must be 0, 90, 180, or 270.");
      }
      rotation = value;
    } else if (option === "--seed" && seed === undefined) {
      if (!/^\d+$/.test(value) || Number(value) > 0xffffffff) {
        throw new Error("--seed must be an unsigned 32-bit integer.");
      }
      seed = Number(value);
    } else {
      throw new Error(`Unknown or repeated option "${option}".`);
    }
    index += 1;
  }
  if (
    (views !== undefined && customCamera !== undefined) ||
    (outputFile !== undefined && outputDirectory !== undefined)
  ) {
    throw new Error(
      "--views and --camera or --png and --output-dir cannot be used together.",
    );
  }
  const selectedViews = customCamera ? ["custom"] : (views ?? DEFAULT_VIEWS);
  if (outputFile !== undefined && selectedViews.length !== 1) {
    throw new Error("--png requires exactly one view.");
  }
  return {
    descriptionFile: path.resolve(descriptionFile),
    outputDirectory: outputDirectory
      ? path.resolve(outputDirectory)
      : undefined,
    outputFile: outputFile ? path.resolve(outputFile) : undefined,
    views: selectedViews,
    customCamera,
    rotation: rotation ?? "0",
    seed: seed ?? DEFAULT_SEED,
  };
}

function nearestPaletteIndex(palette, rgb) {
  let selected = 0;
  let bestDistance = Infinity;
  for (let index = 0; index < palette.length / 4; index += 1) {
    const offset = index * 4;
    const distance =
      (palette[offset] - rgb[0]) ** 2 +
      (palette[offset + 1] - rgb[1]) ** 2 +
      (palette[offset + 2] - rgb[2]) ** 2;
    if (distance < bestDistance) {
      selected = index;
      bestDistance = distance;
    }
  }
  return selected;
}

/**
 * Writes `preview.json` next to the generated asset. In `game` mode the
 * parking areas are kept instead of a pre-filled vehicle list, because the
 * game fills them per placed instance.
 */
export async function createPreviewMetadata(
  description,
  assetDirectory,
  seed,
  { game = false } = {},
) {
  const palettePath = path.join(root, "assets", "palette", "core.png");
  const palette = PNG.sync.read(await readFile(palettePath)).data;
  let evidence;
  try {
    evidence = JSON.parse(
      await readFile(
        path.join(path.dirname(description.path), "evidence.json"),
        "utf8",
      ),
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const roofColors = {};
  const materialColors = {};
  for (const [materialId, color] of Object.entries(description.value.colors)) {
    let paletteIndex = color.palette;
    if (
      paletteIndex === undefined &&
      color.sample &&
      evidence?.samples?.[color.sample]
    ) {
      paletteIndex = nearestPaletteIndex(
        palette,
        evidence.samples[color.sample].rgb,
      );
    }
    if (!Number.isInteger(paletteIndex) || paletteIndex < 0) continue;
    const offset = paletteIndex * 4;
    if (offset + 2 >= palette.length) {
      throw new Error(
        `Material palette index is out of range: ${paletteIndex}`,
      );
    }
    materialColors[materialId] = Array.from(
      palette.subarray(offset, offset + 3),
    );
  }
  for (const mass of description.value.masses) {
    const color = materialColors[mass.roof.material];
    if (!color) {
      throw new Error(
        `Could not resolve roof material color: ${mass.roof.material}`,
      );
    }
    roofColors[mass.id] = color;
  }
  const detailColor =
    Object.values(materialColors)[0] ?? Array.from(palette.subarray(0, 3));
  const preview = { roofColors, detailColor };
  const lot = description.value.lot;
  if (lot) {
    const lotColors = {};
    for (const material of [
      lot.ground,
      ...lot.surfaces.map((surface) => surface.material),
    ]) {
      if (!materialColors[material]) {
        throw new Error(`Could not resolve lot material color: ${material}`);
      }
      lotColors[material] = materialColors[material];
    }
    const lotPropsPath = path.join(assetDirectory, "lot_props.json");
    const lotProps = JSON.parse(await readFile(lotPropsPath, "utf8"));
    const constants = JSON.parse(
      await readFile(
        path.join(
          root,
          "packages",
          "shared",
          "generated",
          "building-validation-constants.json",
        ),
        "utf8",
      ),
    );
    const markingOffset = constants.building.parkingMarkingPaletteIndex * 4;
    preview.lotColors = lotColors;
    preview.markingColor = Array.from(
      palette.subarray(markingOffset, markingOffset + 3),
    );
    preview.trees = lotProps.trees;
    if (lotProps.props) preview.props = lotProps.props;
    if (game) {
      preview.parking = lotProps.parking;
    } else {
      preview.vehicles = JSON.parse(
        execFileSync(
          process.execPath,
          [
            "--experimental-strip-types",
            "tools/building-description/cli.mjs",
            "fill-parking",
            lotPropsPath,
            "--seed",
            String(seed),
          ],
          { cwd: root, encoding: "utf8" },
        ),
      );
    }
  }
  await writeFile(
    path.join(assetDirectory, "preview.json"),
    `${JSON.stringify(preview)}\n`,
  );
}

async function startVite(isolated) {
  if (!isolated) {
    const response = await fetch("http://127.0.0.1:5173").catch(
      () => undefined,
    );
    if (response?.ok) return undefined;
  }
  const vitePath = requireFromGame.resolve("vite");
  const { createServer } = await import(pathToFileURL(vitePath).href);
  const server = await createServer({
    configFile: path.join(gameRoot, "vite.config.ts"),
    root: gameRoot,
    ...(isolated && { logLevel: "error" }),
    server: {
      host: "127.0.0.1",
      port: isolated ? testPort(3) : 5173,
      strictPort: !isolated,
    },
  });
  try {
    await server.listen();
  } catch (error) {
    await server.close();
    throw error;
  }
  return server;
}

const reconstructionNames = {
  iso: "ref",
  north: "n",
  east: "e",
  south: "s",
  west: "w",
  top: "top",
};

async function renderViews(args, reconstruction) {
  const options = parseRenderArguments(args);
  const descriptionText = await readFile(options.descriptionFile, "utf8");
  const descriptionValue = JSON.parse(descriptionText);
  const temporaryDirectory = path.join(
    publicRoot,
    `render-headless-${randomUUID()}`,
  );
  await mkdir(temporaryDirectory);
  const assetDirectory = `/${path.basename(temporaryDirectory)}`;
  const assetId = String(descriptionValue.id ?? "building").replace(
    /[^a-zA-Z0-9_-]/g,
    "_",
  );
  const outputDirectory =
    options.outputDirectory ??
    (options.outputFile ? path.dirname(options.outputFile) : undefined) ??
    path.join(
      root,
      "docs",
      "reports",
      "review",
      "scenes",
      "buildings",
      assetId,
    );
  let server;
  let browser;
  try {
    const buildStart = performance.now();
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "tools/building-description/cli.mjs",
        "build",
        options.descriptionFile,
        temporaryDirectory,
      ],
      { cwd: root, stdio: reconstruction ? "pipe" : "inherit" },
    );
    await createPreviewMetadata(
      { path: options.descriptionFile, value: descriptionValue },
      temporaryDirectory,
      options.seed,
    );
    const buildMs = performance.now() - buildStart;
    const renderStart = performance.now();
    await mkdir(outputDirectory, { recursive: true });
    server = await startVite(Boolean(reconstruction));
    const url = server?.resolvedUrls?.local[0] ?? "http://127.0.0.1:5173/";
    const { chromium } = requireFromGame("@playwright/test");
    browser = await chromium.launch({
      headless: true,
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    });
    const page = await browser.newPage({
      viewport: { width: 1200, height: 900 },
      deviceScaleFactor: 1,
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    let silhouetteAspect;
    for (const view of options.views) {
      const query = new URLSearchParams({
        test: "building_preview",
        asset: assetDirectory,
        view,
        rotate: options.rotation,
      });
      if (reconstruction?.measure && view === "iso") query.set("measure", "1");
      if (options.customCamera) {
        query.set("alpha", String(options.customCamera.alpha));
        query.set("beta", String(options.customCamera.beta));
      }
      await page.goto(`${url}?${query}`, {
        waitUntil: "domcontentloaded",
      });
      await page.locator("#app").waitFor({ state: "visible", timeout: 30000 });
      await page
        .locator('#app[data-test-ready="true"]')
        .waitFor({ timeout: 90000 });
      await page.waitForFunction(
        () =>
          Number(
            document.querySelector("#app")?.getAttribute("data-render-frame"),
          ) > 0,
        undefined,
        { timeout: 10000 },
      );
      if (reconstruction?.measure && view === "iso") {
        await page.locator("#app[data-silhouette-aspect]").waitFor();
        silhouetteAspect = Number(
          await page.locator("#app").getAttribute("data-silhouette-aspect"),
        );
        if (!(Number.isFinite(silhouetteAspect) && silhouetteAspect > 0)) {
          throw new Error(
            "Building preview returned an invalid silhouette aspect ratio.",
          );
        }
      }
      const outputPath = path.join(
        options.outputFile ??
          path.join(
            outputDirectory,
            reconstruction
              ? `${reconstructionNames[view]}.png`
              : `${assetId}_${view}.png`,
          ),
      );
      await mkdir(path.dirname(outputPath), { recursive: true });
      await page.locator(".game-canvas").screenshot({ path: outputPath });
      if (errors.length) {
        throw new Error(
          `Building preview emitted browser errors:\n${errors.join("\n")}`,
        );
      }
      if (!reconstruction) console.log(`Rendered ${view} → ${outputPath}`);
    }
    if (reconstruction) {
      await cp(temporaryDirectory, reconstruction.assetDirectory, {
        recursive: true,
      });
    }
    return {
      buildMs,
      renderMs: performance.now() - renderStart,
      silhouetteAspect,
    };
  } finally {
    await browser?.close();
    await server?.close();
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export function renderReconstruction(
  description,
  renders,
  assetDirectory,
  measure,
) {
  return renderViews(["views", description, "--output-dir", renders], {
    assetDirectory,
    measure,
  });
}

export async function runCli(args) {
  await renderViews(args);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  runCli(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
