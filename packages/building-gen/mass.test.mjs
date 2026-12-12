import assert from "node:assert/strict";
import test from "node:test";
import { buildMassShell } from "./mass.ts";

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
