import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { generateTreePlacements } from "./vegetation";

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const corners = GAME_CONSTANTS.terrain.cornersPerTile;

function flatTerrain(): Float32Array {
  return new Float32Array(side * side * corners * 3);
}

function setTileHeights(
  positions: Float32Array,
  tileX: number,
  tileZ: number,
  heights: readonly number[],
): void {
  const tileIndex = tileZ * side + tileX;
  for (let corner = 0; corner < corners; corner++) {
    positions[(tileIndex * corners + corner) * 3 + 1] =
      heights[corner] * GAME_CONSTANTS.terrain.heightStepMeters;
  }
}

function setWater(mask: Uint8Array, tileX: number, tileZ: number): void {
  const tileIndex = tileZ * side + tileX;
  mask[Math.floor(tileIndex / 8)] |= 1 << (tileIndex % 8);
}

describe("procedural vegetation", () => {
  it("is deterministic across repeated chunk requests and uses clustered placement", () => {
    const terrain = flatTerrain();
    const water = new Uint8Array(Math.ceil((side * side) / 8));
    const options = [
      42n,
      -1,
      -1,
      terrain,
      water,
      GAME_CONSTANTS.vegetation.defaultDensityPercent,
    ] as const;
    const first = generateTreePlacements(...options);
    generateTreePlacements(42n, 0, 0, terrain, water, 100);
    const repeated = generateTreePlacements(...options);

    expect(first).toEqual(repeated);
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(side * side);
    for (const tree of first) {
      expect(tree.x % GAME_CONSTANTS.grid.metersPerPropCell).toBe(
        GAME_CONSTANTS.grid.metersPerPropCell / 2,
      );
      expect(tree.z % GAME_CONSTANTS.grid.metersPerPropCell).toBe(
        GAME_CONSTANTS.grid.metersPerPropCell / 2,
      );
    }
  });

  it("excludes water and slopes over the configured limit", () => {
    const terrain = flatTerrain();
    const water = new Uint8Array(Math.ceil((side * side) / 8));
    setWater(water, 0, 0);
    setTileHeights(terrain, 1, 0, [
      0,
      0,
      GAME_CONSTANTS.vegetation.maxSlopeSteps + 1,
      0,
    ]);

    const placements = generateTreePlacements(
      42n,
      0,
      0,
      terrain,
      water,
      GAME_CONSTANTS.vegetation.densityMaxPercent,
    );

    expect(
      placements.every(
        (tree) =>
          !(
            tree.x < GAME_CONSTANTS.grid.metersPerTile &&
            tree.z < GAME_CONSTANTS.grid.metersPerTile
          ) &&
          !(
            tree.x >= GAME_CONSTANTS.grid.metersPerTile &&
            tree.x < GAME_CONSTANTS.grid.metersPerTile * 2 &&
            tree.z < GAME_CONSTANTS.grid.metersPerTile
          ),
      ),
    ).toBe(true);
  });

  it("respects density and per-tile instance limits", () => {
    const terrain = flatTerrain();
    const water = new Uint8Array(Math.ceil((side * side) / 8));
    expect(generateTreePlacements(42n, 0, 0, terrain, water, 0)).toEqual([]);

    const placements = generateTreePlacements(
      42n,
      0,
      0,
      terrain,
      water,
      GAME_CONSTANTS.vegetation.densityMaxPercent,
    );
    const counts = new Map<string, number>();
    for (const tree of placements) {
      const tile = `${Math.floor(tree.x / GAME_CONSTANTS.grid.metersPerTile)},${Math.floor(tree.z / GAME_CONSTANTS.grid.metersPerTile)}`;
      counts.set(tile, (counts.get(tile) ?? 0) + 1);
    }
    expect(
      [...counts.values()].every(
        (count) => count <= GAME_CONSTANTS.vegetation.maxTreesPerTile,
      ),
    ).toBe(true);
  });
});
