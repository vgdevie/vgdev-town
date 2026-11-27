import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  composeChunkTerrainTexture,
  surfaceTintShadeOffset,
  type TerrainArt,
} from "./terrain-material";
import type { TerrainGeometry } from "../streaming/terrain-geometry";

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const halo = GAME_CONSTANTS.terrain.surfaceHaloTiles;
const haloWidth = side + halo * 2;
const tilePixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
const paletteRows = GAME_CONSTANTS.palette.coreRampCount;
const paletteWidth = GAME_CONSTANTS.palette.coreColorCountMin / paletteRows;
const sourceShade = Math.floor(paletteWidth / 2);

function art(): TerrainArt {
  const palette = new Uint8Array(GAME_CONSTANTS.palette.coreColorCountMin * 4);
  for (
    let index = 0;
    index < GAME_CONSTANTS.palette.coreColorCountMin;
    index++
  ) {
    palette.set([index, 255 - index, index * 2, 255], index * 4);
  }
  return {
    palette,
    textureIndices: Array.from(
      { length: GAME_CONSTANTS.terrain.surfacePavement + 1 },
      () => new Uint8Array(tilePixels * tilePixels).fill(sourceShade),
    ),
  };
}

function geometry(): TerrainGeometry {
  return {
    positions: new Float32Array(),
    normals: new Float32Array(),
    uvs: new Float32Array(),
    indices: new Uint16Array(),
    walls: {
      positions: new Float32Array(),
      normals: new Float32Array(),
      uvs: new Float32Array(),
      indices: new Uint16Array(),
    },
    surfaceHalo: new Uint8Array(haloWidth * haloWidth).fill(
      GAME_CONSTANTS.terrain.surfaceGrass,
    ),
    lightingBands: new Uint8Array(side * side).fill(
      GAME_CONSTANTS.terrain.paletteShadeOffset,
    ),
  };
}

function colorAt(
  texture: ReturnType<typeof composeChunkTerrainTexture>,
  x: number,
  y: number,
): number[] {
  const offset = (y * texture.width + x) * 4;
  return [...texture.pixels.subarray(offset, offset + 4)];
}

function surfaceAt(
  texture: ReturnType<typeof composeChunkTerrainTexture>,
  x: number,
  y: number,
): number {
  return Math.floor(colorAt(texture, x, y)[0] / paletteWidth);
}

describe("terrain material composition", () => {
  it("uses a 4x4 Bayer transition between neighboring surface textures", () => {
    const terrain = geometry();
    const center = halo * haloWidth + halo;
    terrain.surfaceHalo[center - 1] = GAME_CONSTANTS.terrain.surfaceDirt;

    const texture = composeChunkTerrainTexture(art(), terrain, 0, 0);
    expect(surfaceAt(texture, 0, tilePixels / 2)).toBe(
      GAME_CONSTANTS.terrain.surfaceDirt,
    );
    expect(
      surfaceAt(
        texture,
        GAME_CONSTANTS.terrain.surfaceTransitionBandPixels,
        tilePixels / 2,
      ),
    ).toBe(GAME_CONSTANTS.terrain.surfaceGrass);
  });

  it("blends a seam symmetrically without swapping whole edge pixels", () => {
    const terrain = geometry();
    const center = halo * haloWidth + halo;
    terrain.surfaceHalo[center + 1] = GAME_CONSTANTS.terrain.surfaceDirt;
    const texture = composeChunkTerrainTexture(art(), terrain, 0, 0);
    const grass = GAME_CONSTANTS.terrain.surfaceGrass;
    const dirt = GAME_CONSTANTS.terrain.surfaceDirt;
    const band = GAME_CONSTANTS.terrain.surfaceTransitionBandPixels;
    // Middle rows only: the dirt tile's other edges also blend into grass.
    const rows = tilePixels / 2;
    const share = (x: number, surface: number) =>
      Array.from({ length: rows }, (_, y) =>
        surfaceAt(texture, x, y + rows / 2),
      ).filter((value) => value === surface).length / rows;

    let ownTotal = 0;
    let otherTotal = 0;
    for (let offset = 0; offset < band; offset++) {
      ownTotal += share(tilePixels - 1 - offset, dirt);
      otherTotal += share(tilePixels + offset, grass);
    }
    expect(ownTotal).toBeGreaterThan(0);
    expect(otherTotal).toBeCloseTo(ownTotal);
    expect(share(tilePixels - 1, dirt)).toBeLessThan(1);
    expect(share(tilePixels, grass)).toBeLessThan(1);
    expect(share(tilePixels - 1 - band, dirt)).toBe(0);
  });

  it("blends toward a surface that only touches a tile corner", () => {
    const terrain = geometry();
    const center = halo * haloWidth + halo;
    terrain.surfaceHalo[center - haloWidth - 1] =
      GAME_CONSTANTS.terrain.surfaceDirt;
    const texture = composeChunkTerrainTexture(art(), terrain, 0, 0);
    expect(surfaceAt(texture, 0, 0)).toBe(GAME_CONSTANTS.terrain.surfaceDirt);
  });

  it("rejects incomplete per-chunk surface data", () => {
    const terrain = geometry();
    terrain.surfaceHalo = new Uint8Array(1);
    expect(() => composeChunkTerrainTexture(art(), terrain, 0, 0)).toThrow(
      "Invalid terrain surface or lighting data.",
    );
  });

  it("applies deterministic tile tint without changing terrain data", () => {
    const terrain = geometry();
    const surfaces = terrain.surfaceHalo.slice();
    const lightingBands = terrain.lightingBands.slice();
    const first = composeChunkTerrainTexture(art(), terrain, -1, -1, 42n);
    const repeated = composeChunkTerrainTexture(art(), terrain, -1, -1, 42n);
    const otherSeed = composeChunkTerrainTexture(art(), terrain, -1, -1, 43n);
    const tileOffsets = Array.from({ length: side }, (_, tileX) =>
      surfaceTintShadeOffset(42n, tileX - side, -side),
    );

    expect(first.pixels).toEqual(repeated.pixels);
    expect(first.pixels).not.toEqual(otherSeed.pixels);
    expect(terrain.surfaceHalo).toEqual(surfaces);
    expect(terrain.lightingBands).toEqual(lightingBands);
    expect(new Set(tileOffsets).size).toBeGreaterThan(1);
    expect(tileOffsets.every((offset) => offset >= -1 && offset <= 1)).toBe(
      true,
    );
  });
});
