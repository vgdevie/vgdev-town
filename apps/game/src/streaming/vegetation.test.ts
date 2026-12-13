import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { createTreeTemplate, generateTreePlacements } from "./vegetation";

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const corners = GAME_CONSTANTS.terrain.cornersPerTile;

function flatTerrain(): Float32Array {
  return new Float32Array(side * side * corners * 3);
}

function surfaceMap(
  surface: number = GAME_CONSTANTS.terrain.surfaceGrass,
): Uint8Array {
  const width = side + GAME_CONSTANTS.terrain.surfaceHaloTiles * 2;
  return new Uint8Array(width * width).fill(surface);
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
  it("applies the foliage pattern only to the detailed crown", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
      const detailed = createTreeTemplate(scene);
      const simplified = createTreeTemplate(scene, true);
      expect(detailed.material?.getActiveTextures()).toHaveLength(1);
      expect(simplified.material?.getActiveTextures()).toHaveLength(0);
      expect(simplified.isVerticesDataPresent(VertexBuffer.UVKind)).toBe(false);

      const uvs = detailed.getVerticesData(VertexBuffer.UVKind);
      if (!uvs) throw new Error("Missing tree UVs");
      const trunkUvCount = GAME_CONSTANTS.vegetation.trunkSides * 2 * 3 * 2;
      expect(new Set(uvs.slice(0, trunkUvCount)).size).toBe(1);
      expect(new Set(uvs.slice(trunkUvCount)).size).toBeGreaterThan(1);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });

  it("is deterministic across repeated chunk requests and uses clustered placement", () => {
    const terrain = flatTerrain();
    const water = new Uint8Array(Math.ceil((side * side) / 8));
    const surfaces = surfaceMap();
    const options = [
      42n,
      -1,
      -1,
      terrain,
      water,
      surfaces,
      GAME_CONSTANTS.vegetation.defaultDensityPercent,
    ] as const;
    const first = generateTreePlacements(...options);
    generateTreePlacements(42n, 0, 0, terrain, water, surfaces, 100);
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

  it("keeps snow and alpine rock free of trees", () => {
    const water = new Uint8Array(Math.ceil((side * side) / 8));
    for (const surface of [
      GAME_CONSTANTS.terrain.displaySurfaceSnow,
      GAME_CONSTANTS.terrain.surfaceRock,
    ]) {
      expect(
        generateTreePlacements(
          42n,
          0,
          0,
          flatTerrain(),
          water,
          surfaceMap(surface),
          GAME_CONSTANTS.vegetation.densityMaxPercent,
        ),
      ).toEqual([]);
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
      surfaceMap(),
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
    const surfaces = surfaceMap();
    expect(
      generateTreePlacements(42n, 0, 0, terrain, water, surfaces, 0),
    ).toEqual([]);

    const placements = generateTreePlacements(
      42n,
      0,
      0,
      terrain,
      water,
      surfaces,
      GAME_CONSTANTS.vegetation.densityMaxPercent,
    );
    const counts = new Map<string, number>();
    for (const tree of placements) {
      const tile = `${Math.floor(tree.x / GAME_CONSTANTS.grid.metersPerTile)},${Math.floor(tree.z / GAME_CONSTANTS.grid.metersPerTile)}`;
      counts.set(tile, (counts.get(tile) ?? 0) + 1);
    }
    expect(Math.max(...counts.values())).toBeGreaterThanOrEqual(3);
    expect(new Set(counts.values()).size).toBeGreaterThan(1);
    expect(
      [...counts.values()].every(
        (count) => count <= GAME_CONSTANTS.vegetation.maxTreesPerTile,
      ),
    ).toBe(true);

    const sparsePlacements = generateTreePlacements(
      42n,
      0,
      0,
      terrain,
      water,
      surfaces,
      GAME_CONSTANTS.vegetation.defaultDensityPercent,
    );
    expect(sparsePlacements.length).toBeLessThan(placements.length);
  });

  it("does not grow ordinary trees on sand, rock, or pavement", () => {
    const terrain = flatTerrain();
    const water = new Uint8Array(Math.ceil((side * side) / 8));
    for (const surface of [
      GAME_CONSTANTS.terrain.surfaceSand,
      GAME_CONSTANTS.terrain.surfaceRock,
      GAME_CONSTANTS.terrain.surfacePavement,
    ]) {
      expect(
        generateTreePlacements(
          42n,
          0,
          0,
          terrain,
          water,
          surfaceMap(surface),
          GAME_CONSTANTS.vegetation.densityMaxPercent,
        ),
      ).toEqual([]);
    }

    expect(
      generateTreePlacements(
        42n,
        0,
        0,
        terrain,
        water,
        surfaceMap(GAME_CONSTANTS.terrain.surfaceDirt),
        GAME_CONSTANTS.vegetation.densityMaxPercent,
      ),
    ).not.toEqual([]);
  });
});
