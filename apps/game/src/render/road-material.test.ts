import { Buffer } from "node:buffer";
import { expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { composeRoadTexture, sidewalkTilePixels } from "./road-material";

it("matches lot paving to the road sidewalk including joints and noise", () => {
  const { grid, roads, palette } = GAME_CONSTANTS;
  const colors = new Uint8Array(palette.coreColorCount * 4);
  colors.set([160, 170, 190, 255], roads.meshSidewalkPaletteIndex * 4);
  colors.set([110, 120, 130, 255], roads.meshSidewalkJointPaletteIndex * 4);
  const tile = grid.texturePixelsPerTile;
  const width = grid.tilesPerChunkEdge * tile;
  const indices = new Uint8Array(width * width);
  const spacing = roads.meshSidewalkJointSpacingPixels;
  for (let z = 0; z < tile; z++)
    for (let x = 0; x < tile; x++)
      indices[z * width + x] =
        x % spacing && z % spacing
          ? roads.meshSidewalkPaletteIndex
          : roads.meshSidewalkJointPaletteIndex;
  const road = composeRoadTexture(indices, colors, 0, 0);
  const paving = sidewalkTilePixels(colors);
  for (let z = 0; z < tile; z++)
    expect(paving.subarray(z * tile * 4, (z + 1) * tile * 4)).toEqual(
      road.subarray(z * width * 4, (z * width + tile) * 4),
    );
});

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
  expect(
    Buffer.compare(composeRoadTexture(indices, palette, -1, 0), west),
  ).toBe(0);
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

it("stacks atlas layers of crossing bridge decks with gutters, without mixing them", () => {
  const width =
    GAME_CONSTANTS.grid.tilesPerChunkEdge *
    GAME_CONSTANTS.grid.texturePixelsPerTile;
  const gutter = GAME_CONSTANTS.roads.meshAtlasLayerGutterPixels;
  const stride = width + 2 * gutter;
  const rowBytes = width * 4;
  const palette = new Uint8Array(GAME_CONSTANTS.palette.coreColorCount * 4);
  for (let i = 0; i < GAME_CONSTANTS.palette.coreColorCount; i++)
    palette.set([i, i, i, 255], i * 4);
  const layer = new Uint8Array(width * width).fill(
    GAME_CONSTANTS.roads.meshAsphaltPaletteIndex,
  );
  const stacked = new Uint8Array(width * width * 2);
  stacked.set(layer);
  stacked.set(layer, width * width);
  const transparent = GAME_CONSTANTS.roads.meshTransparentTextureIndex;
  stacked.fill(transparent, width * width, width * width + 2);
  stacked[width * width - width] = GAME_CONSTANTS.roads.meshMarkingPaletteIndex;
  const single = composeRoadTexture(layer, palette, 2, -1);
  expect(single).toHaveLength(width * rowBytes);
  const pixels = composeRoadTexture(stacked, palette, 2, -1);
  expect(pixels).toHaveLength(2 * stride * rowBytes);
  const row = (atlasLayer: number, atlasRow: number) =>
    (atlasLayer * stride + gutter + atlasRow) * rowBytes;
  // The noise of every layer follows world texels, like the single layer.
  expect(
    Buffer.compare(
      pixels.subarray(row(1, 0) + 8, row(1, width)),
      single.subarray(8),
    ),
    "upper atlas layer matches the single-layer texture",
  ).toBe(0);
  expect(
    Buffer.compare(
      pixels.subarray(row(0, 0), row(0, width - 1)),
      single.subarray(0, (width - 1) * rowBytes),
    ),
    "lower atlas layer matches the single-layer texture",
  ).toBe(0);
  // A transparent texel bleeds from its own layer, not the layer below.
  expect(pixels.subarray(row(1, 0), row(1, 0) + 3)).toEqual(
    pixels.subarray(row(1, 1), row(1, 1) + 3),
  );
  expect(pixels[row(1, 0) + 3]).toBe(0);
  // Gutters repeat the edge rows of their own layer only.
  for (let gutterRow = 0; gutterRow < gutter; gutterRow++) {
    expect(
      pixels.subarray(row(0, width + gutterRow), row(0, width + gutterRow + 1)),
    ).toEqual(pixels.subarray(row(0, width - 1), row(0, width)));
    expect(
      pixels.subarray(
        row(1, gutterRow - gutter),
        row(1, gutterRow - gutter + 1),
      ),
    ).toEqual(pixels.subarray(row(1, 0), row(1, 1)));
  }
  expect(() =>
    composeRoadTexture(new Uint8Array(width * width + 1), palette, 0, 0),
  ).toThrow();
});
