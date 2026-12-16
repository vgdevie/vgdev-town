import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { composeCameraSheet, parseRenderArguments } from "./cli.mjs";

const { PNG } = createRequire(
  new URL("../building-description/cli.mjs", import.meta.url),
)("pngjs");

test("renders all standard building views by default", () => {
  const parsed = parseRenderArguments(["views", "building.json"]);
  assert.deepEqual(parsed.views, [
    "iso",
    "north",
    "east",
    "south",
    "west",
    "top",
  ]);
  assert.equal(parsed.customCamera, undefined);
});

test("accepts selected views and arbitrary camera angles", () => {
  assert.deepEqual(
    parseRenderArguments(["views", "building.json", "--views", "iso,top"])
      .views,
    ["iso", "top"],
  );
  assert.deepEqual(
    parseRenderArguments(["views", "building.json", "--camera", "45,30"])
      .customCamera,
    { alpha: 45, beta: 30 },
  );
  assert.equal(
    parseRenderArguments([
      "views",
      "building.json",
      "--views",
      "north",
      "--png",
      "north.png",
      "--rotate",
      "90",
    ]).rotation,
    "90",
  );
});

test("parses the lot fill seed", () => {
  assert.equal(parseRenderArguments(["views", "b.json"]).seed, 1);
  assert.equal(
    parseRenderArguments(["views", "b.json", "--seed", "4294967295"]).seed,
    4294967295,
  );
  for (const value of ["-1", "1.5", "4294967296"]) {
    assert.throws(
      () => parseRenderArguments(["views", "b.json", "--seed", value]),
      /--seed must be/,
    );
  }
});

test("selects only supported building LODs", () => {
  const args = ["views", "building.json"];
  assert.equal(parseRenderArguments(args).lod, 0);
  for (const lod of [1, 2]) {
    assert.equal(
      parseRenderArguments([...args, "--lod", String(lod)]).lod,
      lod,
    );
  }
  assert.throws(
    () => parseRenderArguments([...args, "--lod", "3"]),
    /--lod must be/,
  );
  assert.throws(
    () => parseRenderArguments([...args, "--lod", "1", "--lod", "2"]),
    /repeated option/,
  );
});

test("rejects unsupported, repeated, and conflicting view options", () => {
  assert.throws(
    () => parseRenderArguments(["views", "building.json", "--views", "near"]),
    /--views must be/,
  );
  assert.throws(
    () =>
      parseRenderArguments([
        "views",
        "building.json",
        "--views",
        "iso",
        "--camera",
        "0,30",
      ]),
    /cannot be used together/,
  );
  assert.throws(
    () => parseRenderArguments(["views", "building.json", "--camera", "0,91"]),
    /between 0 and 90/,
  );
  assert.throws(
    () =>
      parseRenderArguments([
        "views",
        "building.json",
        "--views",
        "north,east",
        "--png",
        "north.png",
      ]),
    /requires exactly one view/,
  );
});

test("composes the numbered camera presets in a two-column, four-row sheet", () => {
  const images = Array.from({ length: 8 }, (_, index) => {
    const image = new PNG({ width: 120, height: 100 });
    for (let offset = 0; offset < image.data.length; offset += 4) {
      image.data[offset] = index + 1;
      image.data[offset + 3] = 255;
    }
    return image;
  });
  const sheet = composeCameraSheet(images);
  const pixel = (x, y) => [
    ...sheet.data.subarray(
      (y * sheet.width + x) * 4,
      (y * sheet.width + x) * 4 + 4,
    ),
  ];

  assert.equal(sheet.width, 240);
  assert.equal(sheet.height, 4 * (100 + 96));
  assert.deepEqual(pixel(0, 96), [1, 0, 0, 255]);
  assert.deepEqual(pixel(120, 96), [2, 0, 0, 255]);
  assert.deepEqual(pixel(0, 2 * (100 + 96) + 96), [5, 0, 0, 255]);
  assert.deepEqual(pixel(44, 13), [24, 24, 24, 255]);
});
