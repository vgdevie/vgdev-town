import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  composeChunkTerrainTexture,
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

describe("terrain material composition", () => {
  it("uses a 4x4 Bayer transition between neighboring surface textures", () => {
    const terrain = geometry();
    const center = halo * haloWidth + halo;
    terrain.surfaceHalo[center - 1] = GAME_CONSTANTS.terrain.surfaceDirt;

    const texture = composeChunkTerrainTexture(art(), terrain, 0, 0);
    const grassPaletteIndex =
      GAME_CONSTANTS.terrain.surfaceGrass * paletteWidth + sourceShade;
    const dirtPaletteIndex =
      GAME_CONSTANTS.terrain.surfaceDirt * paletteWidth + sourceShade;

    expect(colorAt(texture, 0, tilePixels / 2)[0]).toBe(dirtPaletteIndex);
    expect(
      colorAt(
        texture,
        GAME_CONSTANTS.terrain.surfaceTransitionBandPixels,
        tilePixels / 2,
      )[0],
    ).toBe(grassPaletteIndex);
  });

  it("rejects incomplete per-chunk surface data", () => {
    const terrain = geometry();
    terrain.surfaceHalo = new Uint8Array(1);
    expect(() => composeChunkTerrainTexture(art(), terrain, 0, 0)).toThrow(
      "Invalid terrain surface or lighting data.",
    );
  });
});
