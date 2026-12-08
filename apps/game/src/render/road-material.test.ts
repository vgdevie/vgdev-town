import { expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { composeRoadTexture } from "./road-material";

it("keeps asphalt noise fine, deterministic, and uniform across chunk boundaries", () => {
  const width =
    GAME_CONSTANTS.grid.tilesPerChunkEdge *
    GAME_CONSTANTS.grid.texturePixelsPerTile;
  const palette = new Uint8Array(GAME_CONSTANTS.palette.coreColorCount * 4);
  for (let i = 0; i < GAME_CONSTANTS.palette.coreColorCount; i++)
    palette.set([i, i, i, 255], i * 4);
  const indices = new Uint8Array(width * width).fill(
    GAME_CONSTANTS.roads.meshAsphaltPaletteIndex,
  );
  const west = composeRoadTexture(indices, palette, -1, 0);
  const east = composeRoadTexture(indices, palette, 0, 0);
  expect(composeRoadTexture(indices, palette, -1, 0)).toEqual(west);
  const column = (pixels: Uint8Array, x: number) =>
    Array.from({ length: width }, (_, z) => pixels[(z * width + x) * 4]);
  const westEdge = column(west, width - 1);
  const eastEdge = column(east, 0);
  expect(new Set([...westEdge, ...eastEdge]).size).toBeGreaterThan(1);
  const mean = (values: number[]) =>
    values.reduce((a, b) => a + b, 0) / values.length;
  expect(Math.abs(mean(westEdge) - mean(eastEdge))).toBeLessThan(1);
  expect(Math.max(...westEdge) - Math.min(...westEdge)).toBeLessThanOrEqual(
    (GAME_CONSTANTS.roads.meshSurfaceNoiseModulus - 1) *
      GAME_CONSTANTS.roads.meshSurfaceNoiseAmplitude,
  );
});

it("renders the transparent junction marker with zero alpha and bled colour", () => {
  const width =
    GAME_CONSTANTS.grid.tilesPerChunkEdge *
    GAME_CONSTANTS.grid.texturePixelsPerTile;
  const palette = new Uint8Array(GAME_CONSTANTS.palette.coreColorCount * 4);
  for (let i = 0; i < GAME_CONSTANTS.palette.coreColorCount; i++)
    palette.set([i, i, i, 255], i * 4);
  const indices = new Uint8Array(width * width);
  const shoulder = GAME_CONSTANTS.roads.meshShoulderPaletteIndex;
  indices.fill(GAME_CONSTANTS.roads.meshTransparentTextureIndex, 1, 4);
  indices[4] = shoulder;
  const pixels = composeRoadTexture(indices, palette, 0, 0);
  expect(Array.from(pixels.subarray(0, 4))).toEqual([0, 0, 0, 255]);
  for (let index = 1; index < 4; index++)
    expect(Array.from(pixels.subarray(index * 4, index * 4 + 4))).toEqual([
      shoulder,
      shoulder,
      shoulder,
      0,
    ]);
});
