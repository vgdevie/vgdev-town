/** Loads terrain art, composes chunk textures and creates terrain and wall materials. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { TerrainGeometry } from "../streaming/terrain-geometry";
import { attachInfoData } from "./info-layers/data-store";
import { receiveTerrainShadows } from "./terrain-shadows";

const surfaces = [
  { id: GAME_CONSTANTS.terrain.surfaceGrass, name: "grass" },
  { id: GAME_CONSTANTS.terrain.surfaceDirt, name: "dirt" },
  { id: GAME_CONSTANTS.terrain.surfaceSand, name: "sand" },
  { id: GAME_CONSTANTS.terrain.surfaceRock, name: "rock" },
  { id: GAME_CONSTANTS.terrain.surfacePavement, name: "pavement" },
  { id: GAME_CONSTANTS.terrain.displaySurfaceSnow, name: "snow" },
] as const;
const surfaceNames = surfaces.map(({ name }) => name);
const surfaceIndexById = new Map<number, number>(
  surfaces.map(({ id }, index) => [id, index] as const),
);
const tilePixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
const paletteSize = GAME_CONSTANTS.palette.coreColorCount;
const paletteHeight = GAME_CONSTANTS.palette.coreRampCount;
const paletteWidth = paletteSize / paletteHeight;
if (
  GAME_CONSTANTS.palette.terrainRampCount !== surfaceNames.length ||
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

function surfaceTextureIndex(surface: number): number {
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

function assertImageSize(
  image: ImageData,
  width: number,
  height: number,
  name: string,
): void {
  if (image.width !== width || image.height !== height) {
    throw new Error(
      `${name} must be ${width}x${height}px; received ${image.width}x${image.height}px.`,
    );
  }
}

async function loadImage(url: URL, name: string): Promise<ImageData> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not load ${name}: HTTP ${response.status}.`);
  }
  const bitmap = await createImageBitmap(await response.blob());
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) {
      throw new Error(`Could not read pixels for ${name}.`);
    }
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

const paletteUrl = new URL(
  "../../../../assets/palette/core.png",
  import.meta.url,
);
const textureUrls = [
  new URL("../../../../assets/terrain/grass.png", import.meta.url),
  new URL("../../../../assets/terrain/dirt.png", import.meta.url),
  new URL("../../../../assets/terrain/sand.png", import.meta.url),
  new URL("../../../../assets/terrain/rock.png", import.meta.url),
  new URL("../../../../assets/terrain/pavement.png", import.meta.url),
  new URL("../../../../assets/terrain/snow.png", import.meta.url),
];

export async function loadTerrainArt(): Promise<TerrainArt> {
  const [paletteImage, ...textureImages] = await Promise.all([
    loadImage(paletteUrl, "terrain palette"),
    ...textureUrls.map((url, index) =>
      loadImage(url, `${surfaceNames[index]} terrain texture`),
    ),
  ]);
  assertImageSize(paletteImage, paletteWidth, paletteHeight, "Terrain palette");
  textureImages.forEach((image, index) =>
    assertImageSize(
      image,
      tilePixels,
      tilePixels,
      `${surfaceNames[index]} terrain texture`,
    ),
  );

  const palette = new Uint8Array(paletteSize * 4);
  for (let index = 0; index < paletteSize; index++) {
    palette.set(
      paletteImage.data.subarray(index * 4, index * 4 + 4),
      index * 4,
    );
  }
  const textureIndices = textureImages.map((image, surface) => {
    const colorIndex = new Map<number, number>();
    for (let shade = 0; shade < paletteWidth; shade++) {
      const paletteIndex = surface * paletteWidth + shade;
      const offset = paletteIndex * 4;
      colorIndex.set(
        (palette[offset] << 16) |
          (palette[offset + 1] << 8) |
          palette[offset + 2],
        shade,
      );
    }
    const indices = new Uint8Array(tilePixels * tilePixels);
    for (let pixel = 0; pixel < indices.length; pixel++) {
      const offset = pixel * 4;
      const key =
        (image.data[offset] << 16) |
        (image.data[offset + 1] << 8) |
        image.data[offset + 2];
      const shade = colorIndex.get(key);
      if (shade === undefined) {
        throw new Error(
          `${surfaceNames[surface]} texture uses a color outside its palette ramp.`,
        );
      }
      indices[pixel] = shade;
    }
    return indices;
  });
  return { palette, textureIndices };
}

let sharedArt: Promise<TerrainArt> | undefined;

/** Loads the terrain art once per page; buildings and terrain share the same textures. */
export function sharedTerrainArt(): Promise<TerrainArt> {
  sharedArt ??= loadTerrainArt().catch((error: unknown) => {
    sharedArt = undefined;
    throw error;
  });
  return sharedArt;
}

/** Lighting band of a level terrain tile; mirrors `buildTerrainGeometry`. */
export function flatTerrainLightingBand(): number {
  const [lx, ly, lz] = GAME_CONSTANTS.terrain.lightDirection;
  const levels = GAME_CONSTANTS.terrain.lightingLevels;
  const illumination = Math.max(0, ly / Math.hypot(lx, ly, lz));
  return Math.min(levels - 1, Math.floor(illumination * levels));
}

/** RGBA pixels of one level, untinted grass tile exactly as the terrain draws it. */
export function flatGrassTilePixels(art: TerrainArt): Uint8Array {
  validateTerrainArt(art);
  const grass = surfaceTextureIndex(GAME_CONSTANTS.terrain.surfaceGrass);
  const band =
    flatTerrainLightingBand() - GAME_CONSTANTS.terrain.paletteShadeOffset;
  const texture = art.textureIndices[grass];
  const pixels = new Uint8Array(texture.length * 4);
  for (let pixel = 0; pixel < texture.length; pixel++) {
    const shade = Math.min(
      paletteWidth - 1,
      Math.max(0, texture[pixel] + band),
    );
    const offset = (grass * paletteWidth + shade) * 4;
    pixels.set(art.palette.subarray(offset, offset + 4), pixel * 4);
  }
  return pixels;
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

function validateTerrainArt(art: TerrainArt): void {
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
          const paletteIndex = selectedSurface * paletteWidth + shade;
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

export function createChunkTerrainMaterial(
  scene: Scene,
  name: string,
  art: TerrainArt,
  geometry: TerrainGeometry,
  cx: number,
  cz: number,
  filter: "pixel" | "smooth",
  anisotropy: number,
  seed: bigint = 0n,
): { material: StandardMaterial; texture: RawTexture } {
  const { pixels, width, height } = composeChunkTerrainTexture(
    art,
    geometry,
    cx,
    cz,
    seed,
  );
  const samplingMode =
    filter === "pixel"
      ? Texture.NEAREST_LINEAR_MIPLINEAR
      : Texture.TRILINEAR_SAMPLINGMODE;
  const texture = RawTexture.CreateRGBATexture(
    pixels,
    width,
    height,
    scene,
    true,
    false,
    samplingMode,
  );
  texture.wrapU = Texture.CLAMP_ADDRESSMODE;
  texture.wrapV = Texture.CLAMP_ADDRESSMODE;
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  texture.uScale = 1 / side;
  texture.vScale = 1 / side;
  texture.uOffset = -cx;
  texture.vOffset = -cz;
  texture.anisotropicFilteringLevel =
    filter === "smooth"
      ? anisotropy
      : GAME_CONSTANTS.graphics.defaultAnisotropyLevel;

  const material = new StandardMaterial(`${name}-material`, scene);
  material.diffuseTexture = texture;
  material.emissiveTexture = texture;
  material.emissiveColor = Color3.White();
  receiveTerrainShadows(material, true);
  material.specularColor = Color3.Black();
  attachInfoData(material, { kind: "field", cx, cz });
  return { material, texture };
}

export function createWallMaterial(
  scene: Scene,
  art: TerrainArt,
  concrete = false,
): { material: StandardMaterial; texture: RawTexture } {
  validateTerrainArt(art);
  const width = tilePixels;
  const height = GAME_CONSTANTS.terrain.heightStepPixels;
  const pixels = new Uint8Array(width * height * 4);
  const rock = surfaceTextureIndex(GAME_CONSTANTS.terrain.surfaceRock);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const shade = art.textureIndices[rock][pixel];
    const offset = concrete
      ? GAME_CONSTANTS.roads.bridgeConcretePaletteIndex * 4
      : (rock * paletteWidth + shade) * 4;
    pixels.set(art.palette.subarray(offset, offset + 4), pixel * 4);
    if (concrete) {
      const style = GAME_CONSTANTS.roads;
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      const noise =
        ((x * style.meshSurfaceNoiseXMultiplier +
          y * style.meshSurfaceNoiseZMultiplier +
          x * y) %
          style.meshSurfaceNoiseModulus) -
        Math.floor(style.meshSurfaceNoiseModulus / 2);
      const gray = Math.round(
        (pixels[pixel * 4] + pixels[pixel * 4 + 1] + pixels[pixel * 4 + 2]) / 3,
      );
      for (let channel = 0; channel < 3; channel++)
        pixels[pixel * 4 + channel] = Math.max(
          0,
          Math.min(255, gray + noise * style.meshSurfaceNoiseAmplitude),
        );
    }
  }
  const texture = RawTexture.CreateRGBATexture(
    pixels,
    width,
    height,
    scene,
    true,
    false,
    Texture.NEAREST_LINEAR_MIPLINEAR,
  );
  texture.wrapU = Texture.WRAP_ADDRESSMODE;
  texture.wrapV = Texture.WRAP_ADDRESSMODE;
  const material = new StandardMaterial("sharp-edge-rock", scene);
  material.diffuseTexture = texture;
  material.emissiveColor = Color3.White();
  material.specularColor = Color3.Black();
  material.backFaceCulling = false;
  // Let coplanar waterfall faces cover the wall without moving terrain edges.
  material.zOffset = GAME_CONSTANTS.terrain.wallDepthBias;
  receiveTerrainShadows(material);
  return { material, texture };
}
