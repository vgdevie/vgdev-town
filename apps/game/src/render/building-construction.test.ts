import { describe, expect, it } from "vitest";
import {
  footprintMask,
  maskEdges,
  maskRects,
  rasterizeFootprint,
  type BuildingFootprint,
} from "./building-construction";

describe("building footprint", () => {
  it("follows the body roofs instead of the lot and ignores walls", () => {
    const footprint: BuildingFootprint = {
      columns: 4,
      rows: 4,
      cell: 1,
      tops: new Float32Array(16),
      height: 0,
    };
    // A 2x4 roof at 6 m over x 0..2, and a wall at x = 4 reaching 9 m.
    rasterizeFootprint(
      [0, 6, 0, 2, 6, 0, 2, 6, 4, 0, 6, 4, 4, 0, 0, 4, 9, 0, 4, 9, 4],
      [0, 1, 2, 0, 2, 3, 4, 5, 6],
      footprint,
    );
    expect(footprint.height).toBe(9);
    const mask = footprintMask(footprint, 3);
    expect(maskRects(mask, 4, 4)).toEqual([[0, 0, 2, 4]]);
    expect(maskRects(footprintMask(footprint, 6), 4, 4)).toEqual([]);
  });

  it("outlines an L-shaped body with outward normals", () => {
    const mask = new Uint8Array([1, 0, 1, 1]);
    expect(maskRects(mask, 2, 2)).toEqual([
      [0, 0, 1, 2],
      [1, 1, 2, 2],
    ]);
    const edges = maskEdges(mask, 2, 2);
    expect(edges).toHaveLength(6);
    expect(edges).toContainEqual({ x0: 1, z0: 0, x1: 1, z1: 1, nx: 1, nz: 0 });
    expect(edges).toContainEqual({ x0: 0, z0: 2, x1: 2, z1: 2, nx: 0, nz: 1 });
  });
});
