import { GAME_CONSTANTS } from "@vgdev/shared";
import type { TerrainGeometry } from "../streaming/terrain-geometry";

const surfaces = [
  { id: GAME_CONSTANTS.terrain.surfaceGrass, name: "grass" },
  { id: GAME_CONSTANTS.terrain.surfaceDirt, name: "dirt" },
  { id: GAME_CONSTANTS.terrain.surfaceSand, name: "sand" },
  { id: GAME_CONSTANTS.terrain.surfaceRock, name: "rock" },
  { id: GAME_CONSTANTS.terrain.surfacePavement, name: "pavement" },
  { id: GAME_CONSTANTS.terrain.surfaceTile, name: "tile" },
  { id: GAME_CONSTANTS.terrain.displaySurfaceSnow, name: "snow" },
] as const;
// Tiles share the warm stone ramp; snow retains its original palette row.
export function surfaceRamp(surface: number): number {
  if (surface === GAME_CONSTANTS.terrain.surfaceTile)
    return GAME_CONSTANTS.terrain.surfaceRock;
  if (surface === GAME_CONSTANTS.terrain.displaySurfaceSnow)
    return GAME_CONSTANTS.palette.terrainRampCount - 1;
  return surface;
}
export const surfaceNames = surfaces.map(({ name }) => name);
const surfaceIndexById = new Map<number, number>(
  surfaces.map(({ id }, index) => [id, index] as const),
);
export const tilePixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
export const paletteSize = GAME_CONSTANTS.palette.coreColorCount;
export const paletteHeight = GAME_CONSTANTS.palette.coreRampCount;
export const paletteWidth = paletteSize / paletteHeight;
if (
  GAME_CONSTANTS.palette.terrainRampCount !==
    new Set(surfaces.map(({ id }) => surfaceRamp(id))).size ||
  GAME_CONSTANTS.palette.waterRampIndex !==
    GAME_CONSTANTS.palette.terrainRampCount ||
  GAME_CONSTANTS.palette.buildingRampIndex !==
    GAME_CONSTANTS.palette.waterRampIndex + 1 ||
  paletteHeight !== GAME_CONSTANTS.palette.buildingRampIndex + 1 ||
  !Number.isInteger(paletteWidth)
) {
  throw new Error(
    "The terrain palette dimensions do not match its surface ramps.",
  );
}

export function surfaceTextureIndex(surface: number): number {
  const index = surfaceIndexById.get(surface);
  if (index === undefined) {
    throw new RangeError(`Unknown terrain surface id: ${surface}.`);
  }
  return index;
}

export interface TerrainArt {
  palette: Uint8Array;
  textureIndices: readonly Uint8Array[];
}

export interface ChunkTerrainTexture {
  pixels: Uint8Array;
  width: number;
  height: number;
}

export function surfaceTintShadeOffset(
  seed: bigint,
  tx: number,
  tz: number,
): number {
  const wordBits = GAME_CONSTANTS.coordinates.tileCoordinateBits;
  const seedLow = Number(BigInt.asUintN(wordBits, seed));
  const seedHigh = Number(BigInt.asUintN(wordBits, seed >> BigInt(wordBits)));
  const tint = GAME_CONSTANTS.terrain;
  let hash =
    seedLow ^
    seedHigh ^
    Math.imul(tx, tint.surfaceTintHashTxMultiplier) ^
    Math.imul(tz, tint.surfaceTintHashTzMultiplier);
  hash = Math.imul(
    hash ^ (hash >>> tint.surfaceTintHashMixShift),
    tint.surfaceTintHashMixMultiplier,
  );
  hash ^= hash >>> tint.surfaceTintHashFinalShift;
  const offsets = tint.surfaceTintShadeOffsets;
  return (
    offsets[(hash >>> 0) % offsets.length] - tint.surfaceTintShadeOffsetCenter
  );
}

function validateTerrainGeometry(geometry: TerrainGeometry): void {
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const haloWidth = side + GAME_CONSTANTS.terrain.surfaceHaloTiles * 2;
  if (
    geometry.surfaceHalo.length !== haloWidth * haloWidth ||
    geometry.lightingBands.length !== side * side
  ) {
    throw new RangeError("Invalid terrain surface or lighting data.");
  }
}

export function validateTerrainArt(art: TerrainArt): void {
  if (
    art.palette.length !== paletteSize * 4 ||
    art.textureIndices.length !== surfaces.length ||
    art.textureIndices.some(
      (texture) =>
        texture.length !== tilePixels * tilePixels ||
        texture.some((shade) => shade >= paletteWidth),
    )
  ) {
    throw new RangeError("Invalid terrain palette or texture data.");
  }
}

export function composeChunkTerrainTexture(
  art: TerrainArt,
  geometry: TerrainGeometry,
  cx: number,
  cz: number,
  seed: bigint = 0n,
): ChunkTerrainTexture {
  if (!Number.isSafeInteger(cx) || !Number.isSafeInteger(cz)) {
    throw new RangeError("Invalid terrain chunk coordinates.");
  }
  validateTerrainArt(art);
  validateTerrainGeometry(geometry);
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const haloTiles = GAME_CONSTANTS.terrain.surfaceHaloTiles;
  const haloWidth = side + haloTiles * 2;
  const width = side * tilePixels;
  const pixels = new Uint8Array(width * width * 4);
  const transitionWidth = GAME_CONSTANTS.terrain.surfaceTransitionBandPixels;
  const bayerSide = Math.sqrt(GAME_CONSTANTS.terrain.bayer4x4.length);
  const bayer = GAME_CONSTANTS.terrain.bayer4x4;
  const paletteOffset = GAME_CONSTANTS.terrain.paletteShadeOffset;
  const levels = GAME_CONSTANTS.terrain.lightingLevels;

  for (let tileZ = 0; tileZ < side; tileZ++) {
    for (let tileX = 0; tileX < side; tileX++) {
      const tileIndex = tileZ * side + tileX;
      const haloIndex = (tileZ + haloTiles) * haloWidth + tileX + haloTiles;
      const surface = geometry.surfaceHalo[haloIndex];
      const lightingBand = geometry.lightingBands[tileIndex];
      if (!surfaceIndexById.has(surface) || lightingBand >= levels) {
        throw new RangeError(`Invalid terrain data at tile ${tileX},${tileZ}.`);
      }
      const tintOffset = surfaceTintShadeOffset(
        seed,
        cx * side + tileX,
        cz * side + tileZ,
      );
      let hasDifferentNeighbor = false;
      const neighborIndices: number[] = [];
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const neighbor =
            geometry.surfaceHalo[haloIndex + dz * haloWidth + dx];
          neighborIndices.push(surfaceTextureIndex(neighbor));
          if ((dx !== 0 || dz !== 0) && neighbor !== surface) {
            hasDifferentNeighbor = true;
          }
        }
      }
      const tileOriginX = (cx * side + tileX) * tilePixels;
      const tileOriginZ = (cz * side + tileZ) * tilePixels;
      const weights = new Float64Array(surfaces.length);

      for (let pixelZ = 0; pixelZ < tilePixels; pixelZ++) {
        for (let pixelX = 0; pixelX < tilePixels; pixelX++) {
          let selectedSurface = surface;
          if (hasDifferentNeighbor) {
            // Accumulate bilinear weights by material; stable order resolves ties.
            const dx = pixelX < tilePixels / 2 ? -1 : 1;
            const dz = pixelZ < tilePixels / 2 ? -1 : 1;
            const x = Math.abs((pixelX + 0.5) / tilePixels - 0.5);
            const z = Math.abs((pixelZ + 0.5) / tilePixels - 0.5);
            weights.fill(0);
            weights[neighborIndices[4]] += (1 - x) * (1 - z);
            weights[neighborIndices[4 + dx]] += x * (1 - z);
            weights[neighborIndices[4 + dz * 3]] += (1 - x) * z;
            weights[neighborIndices[4 + dz * 3 + dx]] += x * z;
            let best = -1;
            let second = -1;
            for (let candidate = 0; candidate < weights.length; candidate++) {
              if (best < 0 || weights[candidate] > weights[best]) {
                second = best;
                best = candidate;
              } else if (second < 0 || weights[candidate] > weights[second]) {
                second = candidate;
              }
            }
            selectedSurface = surfaces[best].id;
            const difference = weights[best] - weights[second];
            const transitionRange = (2 * transitionWidth) / tilePixels;
            const worldX = tileOriginX + pixelX;
            const worldZ = tileOriginZ + pixelZ;
            const bayerX = ((worldX % bayerSide) + bayerSide) % bayerSide;
            const bayerZ = ((worldZ % bayerSide) + bayerSide) % bayerSide;
            const bayerIndex = bayerZ * bayerSide + bayerX;
            const threshold =
              (Math.max(0, transitionRange - difference) * bayer.length) /
              (2 * transitionRange);
            if (bayer[bayerIndex] < threshold) {
              selectedSurface = surfaces[second].id;
            }
          }

          const selectedTexture =
            art.textureIndices[surfaceTextureIndex(selectedSurface)];
          const sourceIndex = pixelZ * tilePixels + pixelX;
          const shade = Math.min(
            paletteWidth - 1,
            Math.max(
              0,
              selectedTexture[sourceIndex] +
                lightingBand -
                paletteOffset +
                tintOffset,
            ),
          );
          const paletteIndex =
            surfaceRamp(selectedSurface) * paletteWidth + shade;
          const palettePixel = paletteIndex * 4;
          const outputPixel =
            ((tileZ * tilePixels + pixelZ) * width +
              tileX * tilePixels +
              pixelX) *
            4;
          pixels[outputPixel] = art.palette[palettePixel];
          pixels[outputPixel + 1] = art.palette[palettePixel + 1];
          pixels[outputPixel + 2] = art.palette[palettePixel + 2];
          pixels[outputPixel + 3] = art.palette[palettePixel + 3];
        }
      }
    }
  }
  return { pixels, width, height: width };
}
