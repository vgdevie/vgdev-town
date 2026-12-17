import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import { buildFacadeAtlas } from "../../packages/building-gen/facades.ts";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";
import { loadFacadeLibrary } from "./facade-library.mjs";

const root = resolve(import.meta.dirname, "../..");
const palette = new Uint8Array(
  PNG.sync.read(await readFile(resolve(root, "assets/palette/core.png"))).data,
);
const moduleLibrary = await loadFacadeLibrary(
  resolve(root, "assets/facade-modules"),
  palette,
);
const description = JSON.parse(
  await readFile(
    resolve(root, "tools/building-description/fixtures/valid.json"),
    "utf8",
  ),
);

test("loads the temporary module set using only the indexed core palette", () => {
  assert.equal(moduleLibrary.modulesVersion, "0.5.0");
  const modules = moduleLibrary.modules;
  assert.equal(Object.keys(modules).length, 20);
  assert.equal(modules.wall_brick_red.materialId, "brick_red");
  for (const module of Object.values(modules)) {
    assert.equal(module.pixels.length, module.width * module.height);
    assert.equal(module.emissive.length, module.pixels.length);
    assert.ok(
      [...module.pixels].every(
        (index) =>
          index === 255 || index < GAME_CONSTANTS.palette.coreColorCount,
      ),
    );
  }
});

test("composes deterministic pixel-aligned facade and emissive atlases", () => {
  const first = buildFacadeAtlas(description, moduleLibrary.modules, palette);
  const second = buildFacadeAtlas(description, moduleLibrary.modules, palette);
  assert.equal(first.width, second.width);
  assert.equal(first.height, second.height);
  assert.deepEqual(first.pixels, second.pixels);
  assert.deepEqual(first.emissive, second.emissive);
  assert.deepEqual(first.regions, second.regions);
  assert.deepEqual(
    first.regions.map(({ facade }) => facade),
    ["n", "e", "s", "w"],
  );
  assert.ok(
    [...first.pixels].every(
      (index) => index < GAME_CONSTANTS.palette.coreColorCount,
    ),
  );
  assert.ok(first.emissive.some((value) => value === 255));
  assert.ok([...first.emissive].every((value) => value === 0 || value === 255));
  const hash = (atlas) =>
    createHash("sha256")
      .update(atlas.pixels)
      .update(atlas.emissive)
      .digest("hex");
  assert.equal(hash(first), hash(second));
});

test("maps sampled facade colors to the nearest core palette entry", () => {
  const sampledDescription = structuredClone(description);
  sampledDescription.colors.brick_red = { sample: "brick" };
  const sampleIndex = 37;
  const offset = sampleIndex * 4;
  const atlas = buildFacadeAtlas(
    sampledDescription,
    moduleLibrary.modules,
    palette,
    {
      samples: {
        brick: {
          rgb: [palette[offset], palette[offset + 1], palette[offset + 2]],
        },
      },
    },
  );
  assert.ok(
    [...atlas.pixels].every(
      (index) => index < GAME_CONSTANTS.palette.coreColorCount,
    ),
  );
});

test("tiles whole-bay modules over sized tokens on a mass facade override", () => {
  const custom = structuredClone(description);
  custom.details = [];
  const [mass] = custom.masses;
  Object.assign(mass, {
    floors: 2,
    floor_height_px: 12,
    ground_floor_height_px: 12,
    roof: { type: "flat", material: "roof_tile_red", parapet_px: 0 },
    facades: {
      s: {
        material: "brick_red",
        bay_width_px: 8,
        pattern: "B@4 C*3 B@4",
        modules: { C: "win_curtain_glass" },
      },
    },
  });
  const atlas = buildFacadeAtlas(custom, moduleLibrary.modules, palette);
  const curtain = moduleLibrary.modules.win_curtain_glass;
  const region = atlas.regions.find(({ facade }) => facade === "s");
  const pixelAt = (x, y) =>
    atlas.pixels[(region.y + y) * atlas.width + region.x + x];
  for (let y = 0; y < 24; y += 1) {
    for (let x = 4; x < 28; x += 1) {
      const expected =
        curtain.pixels[(y % curtain.height) * curtain.width + ((x - 4) % 8)];
      assert.equal(pixelAt(x, y), expected, `pixel ${x},${y}`);
    }
  }
  const curtainIndices = new Set(curtain.pixels);
  assert.ok(!curtainIndices.has(pixelAt(1, 6)));
  const north = atlas.regions.find(({ facade }) => facade === "n");
  const northPixels = [];
  for (let y = 0; y < north.height; y += 1) {
    for (let x = 0; x < north.width; x += 1) {
      northPixels.push(atlas.pixels[(north.y + y) * atlas.width + north.x + x]);
    }
  }
  // The highlight pixel only exists in the curtain module.
  assert.ok(!northPixels.includes(curtain.pixels[1 * curtain.width + 2]));
  assert.ok(pixelAt(6, 1) === curtain.pixels[1 * curtain.width + 2]);
});

test("packs one baked mass facade beside the three modular facades at native scale", () => {
  const mixed = structuredClone(description);
  mixed.details = [];
  mixed.masses[0].facades = { s: { source: "baked" } };
  const height =
    mixed.masses[0].ground_floor_height_px +
    (mixed.masses[0].floors - 1) * mixed.masses[0].floor_height_px;
  const pixels = new Uint8Array(32 * height).fill(42);
  const atlas = buildFacadeAtlas(
    mixed,
    moduleLibrary.modules,
    palette,
    undefined,
    {
      "main:s": {
        width: 32,
        height,
        pixels,
        emissive: new Uint8Array(pixels.length),
      },
    },
  );
  const south = atlas.regions.find(({ facade }) => facade === "s");
  assert.deepEqual(
    [south.width, south.height],
    [32, height],
    "baked pixels retain the same one-pixel-per-description-pixel scale",
  );
  assert.equal(
    atlas.pixels[south.y * atlas.width + south.x],
    42,
  );
  assert.equal(
    atlas.pixels[(south.y + height - 1) * atlas.width + south.x + 31],
    42,
  );
  assert.deepEqual(
    atlas.regions.map(({ facade }) => facade),
    ["n", "e", "s", "w"],
  );
  assert.throws(
    () =>
      buildFacadeAtlas(mixed, moduleLibrary.modules, palette, undefined, {
        "main:s": {
          width: 31,
          height,
          pixels: new Uint8Array(31 * height),
          emissive: new Uint8Array(31 * height),
        },
      }),
    /dimensions do not match/,
  );
});
