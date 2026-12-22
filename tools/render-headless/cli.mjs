#!/usr/bin/env node
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { testPort } from "../testing/test-ports.mjs";
import { nearestPaletteIndex as nearestPaletteIndexLab } from "../../packages/shared/color.ts";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";
import { CAMERA_PRESETS } from "./camera-presets.mjs";
import { readReferenceModel } from "./reference-model.mjs";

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
const CAMERA_SHEET_COLUMNS = 2;
const CAMERA_SHEET_ROWS = 4;
const CAMERA_SHEET_HEADER_HEIGHT = 96;
const DIGITS = {
  1: ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  2: ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  3: ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  4: ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  5: ["11111", "10000", "10000", "11110", "00001", "00001", "11110"],
  6: ["01110", "10000", "10000", "11110", "10001", "10001", "01110"],
  7: ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  8: ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
};

export function parseRenderArguments(args) {
  const model = args[0] === "model";
  if (!model && args[0] !== "views") {
    throw new Error(
      "Usage: render views <description.json> [--lod 0|1|2] [--seed <uint32>]\n" +
        "       render model <model.glb> [--flat]\n" +
        "Both commands accept [--output-dir <directory> | --png <file>] [--views <list> | --camera <alpha,beta>] [--rotate 0|90|180|270].",
    );
  }
  const descriptionFile = args[1];
  if (!descriptionFile || descriptionFile.startsWith("--")) {
    throw new Error(
      model
        ? "A GLB file is required."
        : "A building description file is required.",
    );
  }
  let outputDirectory;
  let outputFile;
  let views;
  let customCamera;
  let rotation;
  let seed;
  let lod;
  let flat = false;
  for (let index = 2; index < args.length; index += 1) {
    const option = args[index];
    if (model && option === "--flat" && !flat) {
      flat = true;
      continue;
    }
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
    } else if (!model && option === "--seed" && seed === undefined) {
      if (!/^\d+$/.test(value) || Number(value) > 0xffffffff) {
        throw new Error("--seed must be an unsigned 32-bit integer.");
      }
      seed = Number(value);
    } else if (!model && option === "--lod" && lod === undefined) {
      if (!/^[012]$/.test(value)) throw new Error("--lod must be 0, 1, or 2.");
      lod = Number(value);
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
    lod: lod ?? 0,
    model,
    flat,
  };
}

function nearestPaletteIndex(palette, rgb) {
  return nearestPaletteIndexLab(palette, rgb).index;
}

export function composeCameraSheet(images, presets = CAMERA_PRESETS) {
  if (
    images.length !== CAMERA_SHEET_COLUMNS * CAMERA_SHEET_ROWS ||
    presets.length !== images.length ||
    images.some(
      ({ width, height }) =>
        width !== images[0].width || height !== images[0].height,
    )
  ) {
    throw new Error(
      `Camera sheet requires eight equal-sized images; received ${images.map(({ width, height }) => `${width}x${height}`).join(", ")}.`,
    );
  }
  const imageWidth = images[0].width;
  const imageHeight = images[0].height;
  const cellHeight = imageHeight + CAMERA_SHEET_HEADER_HEIGHT;
  const sheet = new PNG({
    width: imageWidth * CAMERA_SHEET_COLUMNS,
    height: cellHeight * CAMERA_SHEET_ROWS,
  });
  sheet.data.fill(255);
  for (let index = 0; index < images.length; index += 1) {
    const column = index % CAMERA_SHEET_COLUMNS;
    const row = Math.floor(index / CAMERA_SHEET_COLUMNS);
    const x = column * imageWidth;
    const y = row * cellHeight;
    const image = images[index];
    for (let imageRow = 0; imageRow < imageHeight; imageRow += 1) {
      const sourceStart = imageRow * imageWidth * 4;
      const destinationStart =
        ((y + CAMERA_SHEET_HEADER_HEIGHT + imageRow) * sheet.width + x) * 4;
      image.data.copy(
        sheet.data,
        destinationStart,
        sourceStart,
        sourceStart + imageWidth * 4,
      );
    }
    const glyph = DIGITS[presets[index].number];
    if (!glyph) throw new Error("Camera preset numbers must be 1 through 8.");
    const scale = 10;
    const originX = x + 24;
    const originY = y + 13;
    for (let glyphY = 0; glyphY < glyph.length; glyphY += 1) {
      for (let glyphX = 0; glyphX < glyph[glyphY].length; glyphX += 1) {
        if (glyph[glyphY][glyphX] !== "1") continue;
        for (let pixelY = 0; pixelY < scale; pixelY += 1) {
          for (let pixelX = 0; pixelX < scale; pixelX += 1) {
            const offset =
              ((originY + glyphY * scale + pixelY) * sheet.width +
                originX +
                glyphX * scale +
                pixelX) *
              4;
            sheet.data[offset] = 24;
            sheet.data[offset + 1] = 24;
            sheet.data[offset + 2] = 24;
            sheet.data[offset + 3] = 255;
          }
        }
      }
    }
  }
  return sheet;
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
  for (const mass of description.value.masses ?? []) {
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
  const lotPropsPath = path.join(assetDirectory, "lot_props.json");
  const lotProps =
    lot || description.value.sockets?.some(({ prop }) => prop)
      ? JSON.parse(await readFile(lotPropsPath, "utf8"))
      : undefined;
  if (lotProps?.props) preview.props = lotProps.props;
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

async function renderViews(args, reconstruction, cameraSheet) {
  const options = parseRenderArguments(args);
  const visual = reconstruction?.visual;
  const model =
    options.model || visual
      ? await readReferenceModel(
          visual?.file ?? options.descriptionFile,
          visual?.sha256,
        )
      : undefined;
  const descriptionValue = options.model
    ? undefined
    : JSON.parse(await readFile(options.descriptionFile, "utf8"));
  const temporaryDirectory = path.join(
    publicRoot,
    `render-headless-${randomUUID()}`,
  );
  await mkdir(temporaryDirectory);
  const assetDirectory = `/${path.basename(temporaryDirectory)}`;
  const assetId = String(
    descriptionValue?.id ?? path.parse(options.descriptionFile).name,
  ).replace(/[^a-zA-Z0-9_-]/g, "_");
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
    if (model)
      await writeFile(path.join(temporaryDirectory, "reference.glb"), model);
    if (descriptionValue) {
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
    }
    const buildMs = performance.now() - buildStart;
    const renderStart = performance.now();
    if (!cameraSheet) await mkdir(outputDirectory, { recursive: true });
    server = await startVite(
      Boolean(reconstruction) || options.model || options.lod !== 0,
    );
    const url = server?.resolvedUrls?.local[0] ?? "http://127.0.0.1:5173/";
    const { chromium } = requireFromGame("@playwright/test");
    browser = await chromium.launch({
      headless: true,
      chromiumSandbox: Boolean(model),
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    });
    const page = await browser.newPage({
      viewport: { width: 1200, height: 900 },
      deviceScaleFactor: 1,
      ...(model && { serviceWorkers: "block" }),
    });
    if (model) {
      const origin = new URL(url).origin;
      await page.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin
          ? route.continue()
          : route.abort(),
      );
    }
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    let silhouetteAspect;
    const views = cameraSheet
      ? cameraSheet.presets.map((preset) => ({ view: "custom", preset }))
      : options.views.map((view) => ({ view }));
    const farViewHeights = reconstruction?.lodRenders
      ? [
          GAME_CONSTANTS.building.lodViewHeightMeters,
          GAME_CONSTANTS.building.lod2ViewHeightMeters,
        ]
      : undefined;
    if (farViewHeights) {
      const view = options.customCamera ? "custom" : "iso";
      views.push(
        { view, lod: 1, filename: "lod1.png" },
        { view, lod: 2, filename: "lod2.png" },
        { view, lod: 1, viewHeight: farViewHeights[0] },
        { view, lod: 2, viewHeight: farViewHeights[1] },
      );
      if (descriptionValue?.geometry?.source === "model")
        views.push({ view, emissiveOnly: true, filename: "night.png" });
    }
    const sheetImages = [];
    const farImages = [];
    const pairedViews = new Map();
    const visualCameras = {};
    if (visual) {
      const sides = ["north", "east", "south", "west"];
      if (options.customCamera) {
        views.push(
          ...sides.map((view) => ({
            view,
            filename: `${reconstructionNames[view]}.png`,
          })),
        );
      }
      views.push(
        ...["iso", ...sides].map((view) => ({
          view: view === "iso" && options.customCamera ? "custom" : view,
          referenceModel: true,
          filename: `${reconstructionNames[view]}.png`,
        })),
      );
    }
    for (const {
      view,
      preset,
      lod = options.lod,
      filename,
      viewHeight,
      referenceModel = false,
      emissiveOnly = false,
    } of views) {
      const query = new URLSearchParams({
        test: "building_preview",
        asset: assetDirectory,
        view,
        rotate: options.rotation,
        lod: String(lod),
      });
      const measure =
        !referenceModel &&
        !emissiveOnly &&
        reconstruction?.measure &&
        lod === 0 &&
        (view === "iso" || view === "custom");
      if (measure) query.set("measure", "1");
      if (emissiveOnly) query.set("emissiveOnly", "1");
      if (viewHeight !== undefined) query.set("viewHeight", String(viewHeight));
      if (options.model || referenceModel) {
        query.set("model", "1");
        if (referenceModel || options.flat) query.set("flat", "1");
      }
      const pairedFrame = referenceModel ? pairedViews.get(view) : undefined;
      if (referenceModel && !pairedFrame)
        throw new Error(`Missing generated ${view} camera.`);
      if (pairedFrame) query.set("viewHeight", String(pairedFrame.viewHeight));
      const camera =
        preset ??
        (reconstruction?.camera && view === "iso"
          ? {
              alphaDegrees: reconstruction.camera.alphaDegrees,
              tiltDegrees: reconstruction.camera.tiltDegrees,
            }
          : undefined) ??
        (view === "custom" ? options.customCamera : undefined);
      if (camera) {
        if (reconstruction?.camera && view === "iso")
          query.set("view", "custom");
        query.set("alpha", String(camera.alphaDegrees ?? camera.alpha));
        query.set(
          "beta",
          String(
            viewHeight === undefined
              ? (camera.tiltDegrees ?? camera.beta)
              : GAME_CONSTANTS.camera.pitchDegrees,
          ),
        );
      }
      await page.goto(`${url}?${query}`, {
        waitUntil: "domcontentloaded",
      });
      await page.locator("#app").waitFor({ state: "visible", timeout: 30000 });
      await page
        .locator(
          '#app[data-test-ready="true"], #app[data-world-status="error"]',
        )
        .waitFor({ timeout: 90000 });
      if (await page.locator('#app[data-world-status="error"]').count()) {
        throw new Error(`Building preview failed:\n${errors.join("\n")}`);
      }
      await page.waitForFunction(
        () =>
          Number(
            document.querySelector("#app")?.getAttribute("data-render-frame"),
          ) > 0,
        undefined,
        { timeout: 10000 },
      );
      if (
        visual &&
        !emissiveOnly &&
        (referenceModel || (lod === 0 && viewHeight === undefined))
      ) {
        const frame = JSON.parse(
          await page.locator("#app").getAttribute("data-preview-camera"),
        );
        if (!referenceModel) pairedViews.set(view, frame);
        else {
          if (JSON.stringify(pairedFrame) !== JSON.stringify(frame))
            throw new Error(
              `Reference model camera differs from generated ${view} camera.`,
            );
          visualCameras[path.parse(filename).name] = frame;
        }
      }
      if (measure) {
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
      let outputPath;
      if (viewHeight !== undefined) {
        farImages.push(
          PNG.sync.read(await page.locator(".game-canvas").screenshot()),
        );
      } else if (cameraSheet) {
        sheetImages.push(
          PNG.sync.read(await page.locator(".game-canvas").screenshot()),
        );
      } else {
        outputPath = path.join(
          (referenceModel
            ? path.join(visual.directory, filename)
            : filename
              ? path.join(outputDirectory, filename)
              : options.outputFile) ??
            path.join(
              outputDirectory,
              reconstruction
                ? `${reconstructionNames[view]}.png`
                : `${assetId}_${view}.png`,
            ),
        );
        await mkdir(path.dirname(outputPath), { recursive: true });
        await page.locator(".game-canvas").screenshot({ path: outputPath });
      }
      if (errors.length) {
        throw new Error(
          `Building preview emitted browser errors:\n${errors.join("\n")}`,
        );
      }
      if (!reconstruction && !cameraSheet)
        console.log(`Rendered ${view} → ${outputPath}`);
    }
    if (reconstruction?.lodRenders) {
      const [left, right] = farImages;
      const sheet = new PNG({
        width: left.width + right.width,
        height: left.height,
      });
      PNG.bitblt(left, sheet, 0, 0, left.width, left.height, 0, 0);
      PNG.bitblt(right, sheet, 0, 0, right.width, right.height, left.width, 0);
      await writeFile(
        path.join(outputDirectory, "far.png"),
        PNG.sync.write(sheet),
      );
    }
    if (cameraSheet) {
      const outputPath = path.resolve(cameraSheet.outputFile);
      await mkdir(path.dirname(outputPath), { recursive: true });
      await new Promise((resolve, reject) => {
        const output = createWriteStream(outputPath);
        const image = composeCameraSheet(sheetImages, cameraSheet.presets);
        output.once("error", reject);
        output.once("finish", resolve);
        image.once("error", reject);
        image.pack().pipe(output);
      });
    }
    if (reconstruction?.assetDirectory) {
      await cp(temporaryDirectory, reconstruction.assetDirectory, {
        recursive: true,
        filter: (file) => path.basename(file) !== "reference.glb",
      });
    }
    return {
      buildMs,
      renderMs: performance.now() - renderStart,
      silhouetteAspect,
      farViewHeights,
      ...(visual && { visualCameras }),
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
  camera,
  visual,
) {
  return renderViews(["views", description, "--output-dir", renders], {
    assetDirectory,
    measure,
    camera,
    visual,
    lodRenders: true,
  });
}

export function renderIsoThumbnail(description, outputFile) {
  return renderViews(
    ["views", description, "--views", "iso", "--png", outputFile],
    { isolated: true },
  );
}

export function renderCameraSheet(description, outputFile, presets) {
  return renderViews(
    ["views", description],
    { isolated: true },
    { outputFile, presets },
  );
}

export function renderCameraPreset(
  description,
  outputFile,
  preset,
  assetDirectory,
  measure,
  visual,
) {
  return renderViews(
    [
      "views",
      description,
      "--camera",
      `${preset.alphaDegrees},${preset.tiltDegrees}`,
      "--png",
      outputFile,
    ],
    {
      assetDirectory,
      measure,
      camera: preset,
      visual,
      lodRenders: true,
    },
  );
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
