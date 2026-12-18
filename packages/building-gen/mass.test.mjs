import assert from "node:assert/strict";
import test from "node:test";
import { buildMassShell } from "./mass.ts";
import { addModelPrism, simplifyModelOutline } from "./model-prism.ts";
import { MeshBuilder } from "./mesh.ts";

test("places a rectangular mass at its local offset and includes the taller first floor", () => {
  const shell = buildMassShell({
    rect_px: [2, 4, 8, 11],
    floors: 3,
    floor_height_px: 10,
    ground_floor_height_px: 16,
  });
  assert.deepEqual(shell.outline, [
    [2, 4],
    [10, 4],
    [10, 15],
    [2, 15],
  ]);
  assert.deepEqual(shell.walls[0], [
    [2, 0, 4],
    [2, 36, 4],
    [10, 36, 4],
    [10, 0, 4],
  ]);
  assert.deepEqual(shell.walls.at(-1), [
    [2, 0, 15],
    [2, 36, 15],
    [2, 36, 4],
    [2, 0, 4],
  ]);
});

test("keeps every prism wall nondegenerate on the smallest valid footprints", () => {
  for (const [shape, count] of [
    ["cyl8", 8],
    ["cyl12", 12],
  ]) {
    for (const rect_px of [
      [5, 6, 8, 8],
      [5, 6, 9, 11],
    ]) {
      const { outline, walls, eaveHeightPx } = buildMassShell({
        rect_px,
        shape,
        floors: 1,
        floor_height_px: 12,
      });
      assert.equal(eaveHeightPx, 12);
      assert.equal(walls.length, count);
      assert.equal(
        new Set(outline.map((point) => point.join(","))).size,
        count,
      );
      for (const axis of [0, 1]) {
        const coordinates = outline.map((point) => point[axis]);
        assert.ok(coordinates.every(Number.isInteger));
        assert.equal(Math.min(...coordinates), rect_px[axis]);
        assert.equal(
          Math.max(...coordinates),
          rect_px[axis] + rect_px[axis + 2],
        );
      }
    }
  }
});

test("simplifies a dense mass deterministically without moving its grid vertices or losing its area", () => {
  const outline = [
    [0, 10],
    [2, 4],
    [5, 1],
    [10, 0],
    [15, 1],
    [18, 4],
    [20, 10],
    [18, 16],
    [15, 19],
    [10, 20],
    [5, 19],
    [2, 16],
  ];
  const area = (points) =>
    Math.abs(
      points.reduce((sum, [x, z], i) => {
        const [nx, nz] = points[(i + 1) % points.length];
        return sum + x * nz - z * nx;
      }, 0),
    ) / 2;
  const simplified = simplifyModelOutline(outline);
  assert.deepEqual(simplified, simplifyModelOutline(outline));
  assert.ok(simplified.length <= 8);
  assert.ok(simplified.every((point) => outline.includes(point)));
  assert.ok(Math.abs(area(simplified) / area(outline) - 1) <= 0.1);
});

test("triangulates a concave prism with caps covering only the outline", () => {
  const mesh = new MeshBuilder("test");
  const outline = simplifyModelOutline([
    [0, 0],
    [8, 0],
    [8, 4],
    [4, 4],
    [4, 8],
    [0, 8],
  ]);
  addModelPrism(mesh, { outline, height: 10 });
  const { indices, positions } = mesh.finish();
  assert.equal(indices.length / 3, 20);
  let capArea = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = positions.subarray(i, i + 9);
    if (ay > 0 && ay === by && ay === cy)
      capArea += Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2;
  }
  assert.equal(capArea, 48 * 0.3125 ** 2);
});
