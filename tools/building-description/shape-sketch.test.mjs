import assert from "node:assert/strict";
import test from "node:test";
import {
  parseObj,
  rasterizeShape,
  shapeIssues,
  summarizeShape,
} from "./shape-sketch.mjs";

/** Closed box in OBJ metres: x east, y up, -z north. */
function objBox([x0, z0, x1, z1], height, first = 1) {
  const corners = [];
  for (const y of [0, height]) {
    for (const [x, z] of [
      [x0, z0],
      [x1, z0],
      [x1, z1],
      [x0, z1],
    ]) {
      corners.push(`v ${x} ${y} ${-z}`);
    }
  }
  const face = (...indices) =>
    `f ${indices.map((index) => `${first + index}/1/1`).join(" ")}`;
  return [
    ...corners,
    face(0, 1, 2, 3),
    face(4, 5, 6, 7),
    face(0, 1, 5, 4),
    face(1, 2, 6, 5),
    face(2, 3, 7, 6),
    face(3, 0, 4, 7),
  ].join("\n");
}

// Tall wing along the north edge, low wing to the south-west (metres).
const lShape = [
  "# L-shaped sketch",
  "o tower",
  objBox([0, 20, 20, 30], 25),
  "o wing",
  objBox([0, 0, 10, 20], 9.375, 9),
].join("\n");

test("parses OBJ vertices and fan-triangulates faces with relative indices", () => {
  const { vertices, triangles } = parseObj(
    "v 0 0 0\nv 1 0 0\nv 1 0 1\nv 0 0 1\nvt 0 0\nf -4 -3 -2 -1\n",
  );
  assert.equal(vertices.length, 4);
  assert.deepEqual(triangles, [
    [0, 1, 2],
    [0, 2, 3],
  ]);
  assert.throws(() => parseObj("v 0 0 0\nf 1 2 3"), /missing vertex/u);
  assert.throws(() => parseObj("v 0 0 0"), /no faces/u);
});

test("rasterizes an L-shaped sketch into floor-quantized box masses", () => {
  const sketch = rasterizeShape(lShape, { anchor: "origin" });
  assert.deepEqual(sketch.footprint_tiles, [2, 3]);
  const summary = summarizeShape(sketch);
  assert.deepEqual(summary.bounds_px, [0, 0, 64, 96]);
  assert.equal(summary.max_floors, 8);
  assert.equal(summary.coverage, 1);
  assert.deepEqual(
    summary.masses.map(({ rect_px, floors }) => ({ rect_px, floors })),
    [
      { rect_px: [0, 64, 64, 32], floors: 8 },
      { rect_px: [0, 0, 32, 64], floors: 3 },
    ],
  );
  const centered = rasterizeShape(lShape, { footprintTiles: [3, 3] });
  assert.deepEqual(summarizeShape(centered).bounds_px, [16, 0, 64, 96]);
  assert.throws(
    () => rasterizeShape(lShape, { footprintTiles: [1, 1] }),
    /does not fit/u,
  );
});

test("reports footprint, occupancy and height mismatches against the sketch", () => {
  const sketch = rasterizeShape(lShape, { anchor: "origin" });
  const mass = (id, rect_px, floors) => ({
    id,
    rect_px,
    floors,
    floor_height_px: 10,
    roof: { type: "flat", material: "roof" },
  });
  const description = {
    footprint_tiles: [2, 3],
    masses: [
      mass("tower", [0, 64, 64, 32], 8),
      mass("wing", [0, 0, 32, 64], 3),
    ],
  };
  assert.deepEqual(shapeIssues(description, sketch), []);
  assert.deepEqual(
    shapeIssues({ ...description, footprint_tiles: [3, 3] }, sketch).map(
      ({ path }) => path,
    ),
    ["/footprint_tiles"],
  );
  assert.deepEqual(
    shapeIssues(
      {
        ...description,
        masses: [mass("tower", [0, 0, 64, 96], 5)],
      },
      sketch,
    ).map(({ code, path }) => `${code} ${path}`),
    ["SHAPE_MISMATCH /masses", "SHAPE_MISMATCH /masses/0/floors"],
  );
  assert.deepEqual(
    shapeIssues(
      {
        ...description,
        masses: [description.masses[0], mass("wing", [0, 0, 32, 64], 6)],
      },
      sketch,
    ).map(({ path }) => path),
    ["/masses/1/floors"],
  );
});
