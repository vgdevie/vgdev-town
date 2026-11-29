import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { validateRoadCatalog, validateRoadPiece } from "./validate.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const catalog = JSON.parse(
  await readFile(resolve(root, "assets/roads/catalog.json"), "utf8"),
);

test("validates the generated road catalog", () => {
  assert.deepEqual(validateRoadCatalog(catalog), []);
});

test("generates every required profile and piece family", () => {
  const profiles = new Set(catalog.pieces.map((piece) => piece.profile));
  const shapes = new Set(catalog.pieces.map((piece) => piece.shape));
  assert.deepEqual(
    [...profiles].sort(),
    [
      "avenue_4",
      "highway_4",
      "highway_6",
      "local_2",
      "local_2_oneway",
      "ramp_1",
    ],
  );
  assert.deepEqual(
    [...shapes].sort(),
    [
      "aux",
      "aux_end",
      "aux_start",
      "curve",
      "dead_end",
      "diverge",
      "merge",
      "ramp_junction",
      "slope",
      "straight",
      "t",
      "transition",
      "x",
    ],
  );
  for (const [profile, sizeNames] of [
    ["local_2", ["curve_2x2", "curve_3x3"]],
    ["avenue_4", ["curve_3x3", "curve_4x4"]],
    ["highway_4", ["curve_4x4", "curve_5x5"]],
    ["highway_6", ["curve_4x4", "curve_5x5"]],
  ]) {
    const names = new Set(
      catalog.pieces
        .filter((piece) => piece.profile === profile)
        .map((piece) => piece.id.split("/")[1]),
    );
    for (const name of sizeNames) assert.ok(names.has(name), `${profile} ${name}`);
  }
});

test("rejects connectors outside the footprint boundary", () => {
  const piece = structuredClone(catalog.pieces[0]);
  piece.connectors[0].offsetPx = Number.MAX_SAFE_INTEGER;
  assert.ok(
    validateRoadPiece(piece).some((message) =>
      message.includes("offsetPx: must lie on the footprint boundary"),
    ),
  );
});

test("rejects disconnected lane curve segments", () => {
  const piece = structuredClone(
    catalog.pieces.find((candidate) =>
      candidate.lanes.some((lane) => lane.segments.length > 0),
    ),
  );
  const lane = piece.lanes[0];
  lane.segments.push({
    type: "line",
    start: { ...lane.segments[0].end, x: lane.segments[0].end.x + 1 },
    end: { ...lane.segments[0].end, x: lane.segments[0].end.x + 2 },
  });
  assert.ok(
    validateRoadPiece(piece).some((message) =>
      message.includes("curve gap exceeds 1 mm"),
    ),
  );
});
