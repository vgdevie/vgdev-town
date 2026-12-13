import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { propCatalogEntry } from "../../../../assets/props/catalog.mts";
import { NATURE_PROP_IDS } from "./nature-biomes";
import {
  createTreeTemplate,
  generateNaturePlacements,
  sampleNatureBiome,
  type NaturePlacement,
} from "./vegetation";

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

  const water = () => new Uint8Array(Math.ceil((side * side) / 8));
  const tileOf = (placement: NaturePlacement) =>
    `${Math.floor(placement.x / GAME_CONSTANTS.grid.metersPerTile)},${Math.floor(placement.z / GAME_CONSTANTS.grid.metersPerTile)}`;
  const category = (placement: NaturePlacement) =>
    propCatalogEntry(placement.prop)?.category;
  const generate = (
    cx = 0,
    cz = 0,
    surfaces = surfaceMap(),
    terrain = flatTerrain(),
    mask = water(),
    density: number = GAME_CONSTANTS.vegetation.densityMaxPercent,
  ) => generateNaturePlacements(42n, cx, cz, terrain, mask, surfaces, density);

  it("is deterministic across repeated chunk requests and stays on the prop subgrid", () => {
    const first = generate(-1, -1);
    generate(0, 0);
    expect(generate(-1, -1)).toEqual(first);
    expect(first.length).toBeGreaterThan(0);
    const halfCell = GAME_CONSTANTS.grid.metersPerPropCell / 2;
    for (const placement of first) {
      expect(NATURE_PROP_IDS).toContain(placement.prop);
      expect(Number.isInteger(placement.x / halfCell)).toBe(true);
      expect(Number.isInteger(placement.z / halfCell)).toBe(true);
    }
  });

  it("never overfills the 4×4 subgrid of a tile", () => {
    const area = new Map<string, number>();
    for (let cz = 0; cz < 3; cz++)
      for (let cx = 0; cx < 3; cx++)
        for (const placement of generate(cx, cz)) {
          const [width, depth] = propCatalogEntry(placement.prop)
            ?.footprint ?? [0, 0];
          const key = `${cx},${cz}:${tileOf(placement)}`;
          area.set(key, (area.get(key) ?? 0) + width * depth);
        }
    const cells = GAME_CONSTANTS.grid.propCellsPerTileEdge ** 2;
    expect(Math.max(...area.values())).toBeLessThanOrEqual(cells);
  });

  it("forms coherent biome zones that continue across chunk seams", () => {
    const span = side * 8;
    const biomes = new Set<number>();
    let same = 0;
    let seamSame = 0;
    let seamPairs = 0;
    for (let tz = 0; tz < span; tz++) {
      for (let tx = 0; tx < span - 1; tx++) {
        const left = sampleNatureBiome(42n, tx, tz, 0).biome;
        const right = sampleNatureBiome(42n, tx + 1, tz, 0).biome;
        biomes.add(left);
        if (left === right) same++;
        if ((tx + 1) % side === 0) {
          seamPairs++;
          if (left === right) seamSame++;
        }
      }
    }
    expect(biomes.size).toBe(GAME_CONSTANTS.vegetation.biomeCount);
    expect(same / (span * (span - 1))).toBeGreaterThan(0.85);
    expect(seamSame / seamPairs).toBeGreaterThan(0.85);
  });

  it("groups species into patches and places every biome palette", () => {
    const species = new Map<string, string>();
    const props = new Set<string>();
    for (let cz = 0; cz < 6; cz++)
      for (let cx = 0; cx < 6; cx++)
        for (const placement of generate(cx, cz)) {
          props.add(placement.prop);
          if (category(placement) !== "tree") continue;
          const [x, z] = tileOf(placement).split(",").map(Number);
          species.set(`${cx * side + x},${cz * side + z}`, placement.prop);
        }
    expect(props).toEqual(new Set(NATURE_PROP_IDS));

    let neighbours = 0;
    let sameNeighbours = 0;
    for (const [key, prop] of species) {
      const [x, z] = key.split(",").map(Number);
      const next = species.get(`${x + 1},${z}`);
      if (next === undefined) continue;
      neighbours++;
      if (next === prop) sameNeighbours++;
    }
    const entries = [...species.values()];
    let randomSame = 0;
    for (let index = 0; index < entries.length; index++)
      if (entries[index] === entries[(index * 7919 + 13) % entries.length])
        randomSame++;
    expect(neighbours).toBeGreaterThan(100);
    expect(sameNeighbours / neighbours).toBeGreaterThan(
      randomSame / entries.length + 0.2,
    );
  });

  it("keeps snow, sand and pavement empty and leaves only boulders on rock", () => {
    for (const surface of [
      GAME_CONSTANTS.terrain.displaySurfaceSnow,
      GAME_CONSTANTS.terrain.surfaceSand,
      GAME_CONSTANTS.terrain.surfacePavement,
    ]) {
      expect(generate(0, 0, surfaceMap(surface))).toEqual([]);
    }
    const rocky = [0, 1, 2, 3].flatMap((cx) =>
      generate(cx, 0, surfaceMap(GAME_CONSTANTS.terrain.surfaceRock)),
    );
    expect(rocky.length).toBeGreaterThan(0);
    expect(rocky.every((placement) => category(placement) === "boulder")).toBe(
      true,
    );
    expect(
      generate(0, 0, surfaceMap(GAME_CONSTANTS.terrain.surfaceDirt)),
    ).not.toEqual([]);
  });

  it("excludes water and limits steep tiles to boulders", () => {
    const { maxSlopeSteps, boulderMaxSlopeSteps } = GAME_CONSTANTS.vegetation;
    const terrain = flatTerrain();
    const mask = water();
    for (let tileZ = 0; tileZ < side; tileZ++) {
      setWater(mask, 0, tileZ);
      setTileHeights(terrain, 1, tileZ, [0, 0, maxSlopeSteps + 1, 0]);
      setTileHeights(terrain, 2, tileZ, [0, 0, boulderMaxSlopeSteps + 1, 0]);
    }
    const placements = [0, 1, 2, 3].flatMap((cz) =>
      generate(0, cz, surfaceMap(), terrain, mask),
    );
    const column = (placement: NaturePlacement) =>
      Math.floor(placement.x / GAME_CONSTANTS.grid.metersPerTile);
    expect(placements.some((placement) => column(placement) === 0)).toBe(false);
    expect(placements.some((placement) => column(placement) === 2)).toBe(false);
    const steep = placements.filter((placement) => column(placement) === 1);
    expect(steep.every((placement) => category(placement) === "boulder")).toBe(
      true,
    );
  });

  it("scales every layer with density", () => {
    expect(generate(0, 0, surfaceMap(), flatTerrain(), water(), 0)).toEqual([]);
    const full = generate(0, 0);
    const sparse = generate(
      0,
      0,
      surfaceMap(),
      flatTerrain(),
      water(),
      GAME_CONSTANTS.vegetation.densityControlStepPercent * 8,
    );
    expect(sparse.length).toBeGreaterThan(0);
    expect(sparse.length).toBeLessThan(full.length);
  });
});
