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
    expect(west.indices.length).toBeGreaterThan(24);
    expect(east.indices.length).toBe(0);
    const seam = Array.from(
      { length: west.positions.length / 3 },
      (_, vertex) => vertex,
    ).filter((vertex) => west.normals[vertex * 3] === 1);
    expect(seam).toHaveLength(8);
    expect(seam.map((vertex) => west.positions[vertex * 3])).toEqual(
      Array(8).fill(GAME_CONSTANTS.grid.metersPerChunkEdge),
    );
    expect(seam.map((vertex) => west.positions[vertex * 3 + 1])).toEqual([
      GAME_CONSTANTS.terrain.wallPlinthHeightPixels *
        GAME_CONSTANTS.grid.metersPerPixel,
      0,
      0,
      GAME_CONSTANTS.terrain.wallPlinthHeightPixels *
        GAME_CONSTANTS.grid.metersPerPixel,
      2 * GAME_CONSTANTS.terrain.heightStepMeters,
      GAME_CONSTANTS.terrain.wallPlinthHeightPixels *
        GAME_CONSTANTS.grid.metersPerPixel,
      GAME_CONSTANTS.terrain.wallPlinthHeightPixels *
        GAME_CONSTANTS.grid.metersPerPixel,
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
    expect(northVertices).toHaveLength(8);
    expect(northVertices.map((i) => walls.positions[i * 3])).toEqual([
      0, 0, 5, 5, 0, 0, 5, 5,
    ]);
    const northIndices = [...walls.indices].filter((i) =>
      northVertices.includes(i),
    );
    expect(northIndices).toHaveLength(6);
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

  it("uses cliff, quay, and manual override types for the same water-adjacent edge", () => {
    const terrain = GAME_CONSTANTS.terrain;
    const dry = buildWallGeometry(
      (x) => tileAt(x),
      () => ({
        edgeFlag: terrain.edgeCliff,
        isWater: false,
      }),
    );
    const wet = buildWallGeometry(
      (x) => tileAt(x),
      (x, _z, side) => ({
        edgeFlag: terrain.edgeCliff,
        isWater: x > 0 && side === "west",
      }),
    );
    const override = buildWallGeometry(
      (x) => tileAt(x),
      (x, _z, side) => ({
        edgeFlag: terrain.edgeCliff,
        isWater: x > 0 && side === "west",
        override: "retaining_wall",
      }),
    );
    const mainFaceColor = (colors: Float32Array) => [
      ...colors.slice(
        GAME_CONSTANTS.terrain.cornersPerTile * 4,
        GAME_CONSTANTS.terrain.cornersPerTile * 4 + 3,
      ),
    ];
    expect(mainFaceColor(dry.colors)).toEqual(terrain.wallCliffTint);
    mainFaceColor(wet.colors).forEach((value, index) =>
      expect(value).toBeCloseTo(terrain.wallQuayTint[index]),
    );
    mainFaceColor(override.colors).forEach((value, index) =>
      expect(value).toBeCloseTo(terrain.wallRetainingTint[index]),
    );
    expect(wet.indices.length).toBeGreaterThan(dry.indices.length);
  });

  it("uses a retaining wall for a road on either side, below water and manual overrides", () => {
    const terrain = GAME_CONSTANTS.terrain;
    const faceColor = (
      roadX: number | undefined,
      water = false,
      manual = false,
    ) => {
      const walls = buildWallGeometry(
        (x) => tileAt(x),
        (x) => ({
          edgeFlag: terrain.edgeCliff,
          isWater: water && x === 1,
          hasRoad: x === roadX,
          override: manual && x === 1 ? "cliff" : undefined,
        }),
      );
      return [
        ...walls.colors.slice(
          terrain.cornersPerTile * 4,
          terrain.cornersPerTile * 4 + 3,
        ),
      ];
    };
    for (const [actual, expected] of [
      [faceColor(undefined), terrain.wallCliffTint],
      [faceColor(0), terrain.wallRetainingTint],
      [faceColor(1), terrain.wallRetainingTint],
      [faceColor(1, true), terrain.wallQuayTint],
      [faceColor(0, true, true), terrain.wallCliffTint],
    ]) {
      expected.forEach((value, index) =>
        expect(actual[index]).toBeCloseTo(value),
      );
    }
  });

  it("uses building occupancy on either side without overriding water or manual choice", () => {
    const terrain = GAME_CONSTANTS.terrain;
    for (const [buildingX, water, override, expected] of [
      [0, false, undefined, terrain.wallRetainingTint],
      [1, false, undefined, terrain.wallRetainingTint],
      [1, true, undefined, terrain.wallQuayTint],
      [0, true, "cliff", terrain.wallCliffTint],
    ] as const) {
      const walls = buildWallGeometry(
        (x) => tileAt(x),
        (x) => ({
          edgeFlag: terrain.edgeCliff,
          isWater: water && x === 1,
          hasBuilding: x === buildingX,
          override: x === 1 ? override : undefined,
        }),
      );
      const actual = walls.colors.slice(
        terrain.cornersPerTile * 4,
        terrain.cornersPerTile * 4 + 3,
      );
      expected.forEach((value, index) =>
        expect(actual[index]).toBeCloseTo(value),
      );
    }
  });

  it("adds a textured top cap and darker plinth band", () => {
    const terrain = GAME_CONSTANTS.terrain;
    const geometry = buildWallGeometry((x) => tileAt(x));
    const colorAt = (vertex: number) => [
      ...geometry.colors.slice(vertex * 4, vertex * 4 + 3),
    ];
    for (const [actual, expected] of [
      [colorAt(0), terrain.wallPlinthTint],
      [colorAt(GAME_CONSTANTS.terrain.cornersPerTile * 2), terrain.wallCapTint],
    ]) {
      expected.forEach((value, index) =>
        expect(actual[index]).toBeCloseTo(value),
      );
    }
    expect(geometry.colors.length).toBe((geometry.positions.length / 3) * 4);
  });
});

function tileAt(x: number): readonly [number, number, number, number] {
  return x <= 0 ? [2, 2, 2, 2] : [0, 0, 0, 0];
}
