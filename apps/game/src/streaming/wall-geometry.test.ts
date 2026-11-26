import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { buildWallGeometry } from "./wall-geometry";

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;

describe("sharp edge geometry", () => {
  it("does not add walls to coincident sloped corners", () => {
    const height = (x: number) => ((x % 2) + 2) % 2;
    const walls = buildWallGeometry((x) => [
      height(x),
      height(x + 1),
      height(x + 1),
      height(x),
    ]);
    expect(walls.indices.length).toBe(0);
  });

  it("closes all sides of a raised tile and owns a chunk seam only once", () => {
    const height = (x: number, z: number) =>
      x === side - 1 && z === 0 ? 2 : 0;
    const build = (cx: number) =>
      buildWallGeometry((x, z) => {
        const h = height(x + cx * side, z);
        return [h, h, h, h];
      });
    const west = build(0);
    const east = build(1);
    expect(west.indices.length).toBe(24);
    expect(east.indices.length).toBe(0);
    const seam = Array.from(
      { length: west.positions.length / 3 },
      (_, vertex) => vertex,
    ).filter((vertex) => west.normals[vertex * 3] === 1);
    expect(seam).toHaveLength(4);
    expect(seam.map((vertex) => west.positions[vertex * 3])).toEqual(
      Array(4).fill(GAME_CONSTANTS.grid.metersPerChunkEdge),
    );
    expect(seam.map((vertex) => west.positions[vertex * 3 + 1])).toEqual([
      2 * GAME_CONSTANTS.terrain.heightStepMeters,
      0,
      0,
      2 * GAME_CONSTANTS.terrain.heightStepMeters,
    ]);
  });

  it("splits intersecting edges without reversed or degenerate triangles", () => {
    const walls = buildWallGeometry((x, z) => {
      if (x === 0 && z === side - 1) return [1, 0, 0, 0];
      if (x === 0 && z === side) return [0, 0, 1, 0];
      return [0, 0, 0, 0];
    });
    const northVertices = Array.from(
      { length: walls.positions.length / 3 },
      (_, i) => i,
    ).filter((i) => walls.normals[i * 3 + 2] === 1);
    expect(northVertices).toHaveLength(4);
    expect(northVertices.map((i) => walls.positions[i * 3])).toEqual([
      0, 0, 5, 5,
    ]);
    const northIndices = [...walls.indices].filter((i) =>
      northVertices.includes(i),
    );
    expect(northIndices).toHaveLength(3);
    for (let offset = 0; offset < walls.indices.length; offset += 3) {
      const [a, b, c] = [...walls.indices.slice(offset, offset + 3)].map(
        (i) => [...walls.positions.slice(i * 3, i * 3 + 3)],
      );
      const ab = b.map((v, i) => v - a[i]);
      const ac = c.map((v, i) => v - a[i]);
      const cross = [
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
      ];
      expect(Math.hypot(...cross)).toBeGreaterThan(0);
    }
  });
});
