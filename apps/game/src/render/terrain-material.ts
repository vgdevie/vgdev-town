/** Loads terrain art, creates terrain and wall materials. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { attachInfoData } from "./info-layers/data-store";
import { receiveTerrainShadows } from "./terrain-shadows";

import {
  surfaceNames,
  surfaceRamp,
  tilePixels,
  paletteSize,
  paletteHeight,
  paletteWidth,
  surfaceTextureIndex,
  validateTerrainArt,
  type TerrainArt,
  type ChunkTerrainTexture,
} from "./terrain-texture";
export {
  composeChunkTerrainTexture,
  surfaceTintShadeOffset,
  type TerrainArt,
  type ChunkTerrainTexture,
} from "./terrain-texture";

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
  new URL("../../../../assets/terrain/tile.png", import.meta.url),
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
      const paletteIndex = surfaceRamp(surface) * paletteWidth + shade;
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

export function createChunkTerrainMaterial(
  scene: Scene,
  name: string,
  { pixels, width, height }: ChunkTerrainTexture,
  cx: number,
  cz: number,
  filter: "pixel" | "smooth",
  anisotropy: number,
): { material: StandardMaterial; texture: RawTexture } {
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
