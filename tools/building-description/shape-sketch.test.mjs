import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  parseObj,
  rasterizeShape,
  shapeLockIssues,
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

test("locks the footprint, mass geometry and roofs to the shape summary", () => {
  const sketch = rasterizeShape(lShape, { anchor: "origin" });
  const shape = summarizeShape(sketch);
  const mass = ({ id, rect_px, floors, roof }) => ({
    id,
    rect_px,
    floors,
    floor_height_px: 10,
    ground_floor_height_px: 10,
    shape: "box",
    setback_px: 0,
    roof: { ...roof, material: "roof" },
  });
  const description = {
    footprint_tiles: [2, 3],
    masses: shape.masses.map(mass),
  };
  assert.deepEqual(shapeLockIssues(description, shape), []);
  assert.deepEqual(
    shapeLockIssues({ ...description, footprint_tiles: [3, 3] }, shape).map(
      ({ path }) => path,
    ),
    ["/footprint_tiles"],
  );
  assert.deepEqual(
    shapeLockIssues(
      {
        ...description,
        masses: [{ ...description.masses[0], floors: 2 }],
      },
      shape,
    ).map(({ code, path }) => `${code} ${path}`),
    ["SHAPE_LOCKED /masses", "SHAPE_LOCKED /masses/0/floors"],
  );
  assert.deepEqual(
    shapeLockIssues(
      {
        ...description,
        masses: [
          {
            ...description.masses[0],
            roof: { ...description.masses[0].roof, type: "gable" },
          },
          description.masses[1],
        ],
      },
      shape,
    ).map(({ path }) => path),
    ["/masses/0/roof/type"],
  );
});

test("recognizes roof planes and reports non-box geometry from OBJ fixtures", async () => {
  const fixture = async (name) =>
    summarizeShape(
      rasterizeShape(
        await readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8"),
        { anchor: "origin" },
      ),
    );
  const flat = await fixture("shape-l-flat.obj");
  assert.equal(flat.masses.length, 2);
  assert.deepEqual(
    flat.masses.map(({ roof }) => roof.type),
    ["flat", "flat"],
  );
  assert.deepEqual(flat.shape_gaps, []);

  const gable = await fixture("shape-gable.obj");
  assert.deepEqual(gable.masses[0].roof, {
    type: "gable",
    ridge_axis: "x",
    pitch: "medium",
  });
  assert.deepEqual(gable.shape_gaps, []);

  const extension = await fixture("shape-shed-extension.obj");
  assert.equal(extension.masses.length, 2);
  assert.deepEqual(
    extension.masses.map(({ roof }) => roof.type),
    ["flat", "shed"],
  );
  assert.equal(extension.masses[1].roof.slope_dir, "w");
  assert.deepEqual(extension.shape_gaps, []);

  const hip = await fixture("shape-hip.obj");
  assert.deepEqual(hip.masses[0].roof, {
    type: "hip",
    pitch: "steep",
  });
  assert.deepEqual(hip.shape_gaps, []);

  const pyramid = summarizeShape(
    rasterizeShape(
      [
        "v 0 0 0",
        "v 10 0 0",
        "v 10 0 -10",
        "v 0 0 -10",
        "v 0 9.375 0",
        "v 10 9.375 0",
        "v 10 9.375 -10",
        "v 0 9.375 -10",
        "v 5 12.5 -5",
        "f 1 4 3 2",
        "f 1 2 6 5",
        "f 4 8 7 3",
        "f 1 5 8 4",
        "f 2 3 7 6",
        "f 5 6 9",
        "f 6 7 9",
        "f 7 8 9",
        "f 8 5 9",
      ].join("\n"),
      { anchor: "origin" },
    ),
  );
  assert.equal(pyramid.masses[0].roof.type, "pyramid");

  const diagonal = await fixture("shape-diagonal-wall.obj");
  assert.ok(diagonal.shape_gaps.some(({ kind }) => kind === "coverage"));
  assert.ok(
    diagonal.shape_gaps.some(({ kind }) => kind === "non_orthogonal_walls"),
  );
});

test("records curved volumes and unsupported roof planes as shape gaps", () => {
  const sides = 8;
  const cylinder = [];
  for (const y of [0, 9.375]) {
    for (let side = 0; side < sides; side++) {
      const angle = (2 * Math.PI * side) / sides;
      cylinder.push(
        `v ${5 + 5 * Math.cos(angle)} ${y} ${-(5 + 5 * Math.sin(angle))}`,
      );
    }
  }
  cylinder.push(`f ${Array.from({ length: sides }, (_, i) => i + 1).join(" ")}`);
  cylinder.push(
    `f ${Array.from({ length: sides }, (_, i) => sides + i + 1).join(" ")}`,
  );
  for (let side = 0; side < sides; side++) {
    const next = (side + 1) % sides;
    cylinder.push(
      `f ${side + 1} ${next + 1} ${sides + next + 1} ${sides + side + 1}`,
    );
  }
  const curved = summarizeShape(
    rasterizeShape(cylinder.join("\n"), { anchor: "origin" }),
  );
  assert.ok(curved.shape_gaps.some(({ kind }) => kind === "curved_volume"));

  const unsupportedRoof = summarizeShape(
    rasterizeShape(
      [
        "v 0 0 0",
        "v 10 0 0",
        "v 10 0 -10",
        "v 0 0 -10",
        "v 0 9.375 0",
        "v 10 12.5 0",
        "v 10 15.625 -10",
        "v 0 12.5 -10",
        "f 1 4 3 2",
        "f 1 2 6 5",
        "f 2 3 7 6",
        "f 3 4 8 7",
        "f 4 1 5 8",
        "f 5 6 7 8",
      ].join("\n"),
      { anchor: "origin" },
    ),
  );
  assert.equal(unsupportedRoof.masses[0].roof.type, "flat");
  assert.ok(
    unsupportedRoof.shape_gaps.some(({ kind }) => kind === "roof"),
  );
});
