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
  assert.equal(moduleLibrary.modulesVersion, "0.3.0");
  const modules = moduleLibrary.modules;
  assert.equal(Object.keys(modules).length, 13);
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
