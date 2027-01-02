import { surfaceRamp } from "./terrain-texture";
import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  composeChunkTerrainTexture,
  flatGrassTilePixels,
  flatTerrainLightingBand,
  surfaceTintShadeOffset,
  type TerrainArt,
} from "./terrain-material";
import type { TerrainGeometry } from "../streaming/terrain-geometry";

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const halo = GAME_CONSTANTS.terrain.surfaceHaloTiles;
const haloWidth = side + halo * 2;
const tilePixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
const paletteRows = GAME_CONSTANTS.palette.coreRampCount;
const paletteWidth = GAME_CONSTANTS.palette.coreColorCount / paletteRows;
const sourceShade = Math.floor(paletteWidth / 2);

function art(): TerrainArt {
  const palette = new Uint8Array(GAME_CONSTANTS.palette.coreColorCount * 4);
  for (let index = 0; index < GAME_CONSTANTS.palette.coreColorCount; index++) {
    palette.set([index, 255 - index, index * 2, 255], index * 4);
  }
  return {
    palette,
    textureIndices: Array.from(
      { length: GAME_CONSTANTS.terrain.displaySurfaceSnow + 1 },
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
      colors: new Float32Array(),
      indices: new Uint16Array(),
    },
    surfaceHalo: new Uint8Array(haloWidth * haloWidth).fill(
      GAME_CONSTANTS.terrain.surfaceGrass,
    ),
    lightingBands: new Uint8Array(side * side).fill(
      GAME_CONSTANTS.terrain.paletteShadeOffset,
    ),
    vegetationSuppression: new Uint8Array(Math.ceil((side * side) / 8)),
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
  it("draws a lot grass tile exactly like an untinted level grass tile", () => {
    const terrain = art();
    const grass = terrain.textureIndices[GAME_CONSTANTS.terrain.surfaceGrass];
    grass.forEach((_, pixel) => (grass[pixel] = pixel % paletteWidth));
    const level = geometry();
    level.lightingBands.fill(flatTerrainLightingBand());
    const chunk = composeChunkTerrainTexture(terrain, level, 0, 0);
    let tile = 0;
    while (surfaceTintShadeOffset(0n, tile % side, Math.floor(tile / side)))
      tile += 1;
    const tileX = tile % side;
    const tileZ = Math.floor(tile / side);
    const lot = flatGrassTilePixels(terrain);
    for (let z = 0; z < tilePixels; z++) {
      for (let x = 0; x < tilePixels; x++) {
        const offset = (z * tilePixels + x) * 4;
        expect([...lot.subarray(offset, offset + 4)]).toEqual(
          colorAt(chunk, tileX * tilePixels + x, tileZ * tilePixels + z),
        );
      }
    }
  });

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
    for (let z = 0; z < haloWidth; z++) {
      for (let x = halo + 1; x < haloWidth; x++) {
        terrain.surfaceHalo[z * haloWidth + x] =
          GAME_CONSTANTS.terrain.surfaceDirt;
      }
    }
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

  it("rounds a corner toward each neighboring material without erasing the tile center", () => {
    for (
      let neighbor = GAME_CONSTANTS.terrain.surfaceDirt;
      neighbor <= GAME_CONSTANTS.terrain.displaySurfaceSnow;
      neighbor++
    ) {
      const terrain = geometry();
      const center = halo * haloWidth + halo;
      terrain.surfaceHalo[center - 1] = neighbor;
      terrain.surfaceHalo[center - haloWidth] = neighbor;
      terrain.surfaceHalo[center - haloWidth - 1] = neighbor;
      const texture = composeChunkTerrainTexture(art(), terrain, 0, 0);
      expect(surfaceAt(texture, 2, 2)).toBe(surfaceRamp(neighbor));
      expect(surfaceAt(texture, tilePixels / 2, tilePixels / 2)).toBe(
        GAME_CONSTANTS.terrain.surfaceGrass,
      );
    }
  });

  it("does not extend a diagonally isolated surface through two other tiles", () => {
    const terrain = geometry();
    const center = halo * haloWidth + halo;
    terrain.surfaceHalo[center - haloWidth - 1] =
      GAME_CONSTANTS.terrain.surfaceDirt;
    const texture = composeChunkTerrainTexture(art(), terrain, 0, 0);
    expect(surfaceAt(texture, 0, 0)).toBe(GAME_CONSTANTS.terrain.surfaceGrass);
  });

  it("only uses participating materials at a three-surface junction", () => {
    const terrain = geometry();
    const center = halo * haloWidth + halo;
    terrain.surfaceHalo[center - 1] = GAME_CONSTANTS.terrain.surfaceSand;
    terrain.surfaceHalo[center - haloWidth] =
      GAME_CONSTANTS.terrain.displaySurfaceSnow;
    const texture = composeChunkTerrainTexture(art(), terrain, 0, 0);
    const found = new Set<number>();
    for (let z = 0; z < tilePixels; z++) {
      for (let x = 0; x < tilePixels; x++) {
        found.add(surfaceAt(texture, x, z));
      }
    }
    expect(found).toEqual(
      new Set([
        GAME_CONSTANTS.terrain.surfaceGrass,
        GAME_CONSTANTS.terrain.surfaceSand,
        surfaceRamp(GAME_CONSTANTS.terrain.displaySurfaceSnow),
      ]),
    );
  });

  it("produces the same rounded boundary at negative chunk coordinates as inside a chunk", () => {
    const make = (cx: number, boundary: number) => {
      const terrain = geometry();
      for (let z = -halo; z < side + halo; z++) {
        for (let x = -halo; x < side + halo; x++) {
          terrain.surfaceHalo[(z + halo) * haloWidth + x + halo] =
            cx * side + x >= boundary && z >= 8
              ? GAME_CONSTANTS.terrain.surfaceSand
              : GAME_CONSTANTS.terrain.surfaceGrass;
        }
      }
      return composeChunkTerrainTexture(art(), terrain, cx, 0);
    };
    const left = make(-1, 0);
    const right = make(0, 0);
    const interior = make(0, 8);
    for (let z = 7 * tilePixels; z < 9 * tilePixels; z++) {
      for (let x = -tilePixels; x < tilePixels; x++) {
        const actual =
          x < 0 ? surfaceAt(left, left.width + x, z) : surfaceAt(right, x, z);
        expect(actual).toBe(surfaceAt(interior, 8 * tilePixels + x, z));
      }
    }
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
