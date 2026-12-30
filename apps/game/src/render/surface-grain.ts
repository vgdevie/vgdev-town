/** Procedural grain textures and atlases for grass, paving, asphalt and roof surfaces. */
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { lotSurfaceKind } from "@vgdev/building-gen/lot-surface";

export type SurfaceGrainKind =
  "grass" | "paving" | "asphalt" | "roof" | "gravel";

/** Texture side in world pixels; matches `treeFoliageUvs`, which projects 16 px per repeat. */
const size = 16;
export { size as surfaceGrainPixels };
const neutral = 220;

export interface SurfaceGrainAtlasLayer {
  kind?: SurfaceGrainKind;
  emissive: readonly [number, number, number];
  specular: readonly [number, number, number];
}

export interface SurfaceGrainAtlas {
  diffuse: RawTexture;
  emissive: RawTexture;
  specular: RawTexture;
}

function hash(x: number, y: number, salt: number): number {
  let value = Math.imul(x + 1, 0x27d4eb2d) ^ Math.imul(y + 1, 0x165667b1);
  value = Math.imul(value ^ salt ^ (value >>> 15), 0x2c1b3c6d);
  value = Math.imul(value ^ (value >>> 12), 0x297a2d39);
  return ((value ^ (value >>> 15)) >>> 0) / 0x100000000;
}

/** Luminance of one texel; 220 is neutral so the palette color stays the average tone. */
function tone(kind: SurfaceGrainKind, x: number, y: number): number {
  const fine = hash(x, y, 0x51);
  // Two-texel clumps so the grain reads as material, not per-texel static.
  const clump = hash(x >> 1, y >> 1, 0x93);
  switch (kind) {
    case "grass": {
      // Short vertical blades: a lighter tip above a darker root.
      const blade = hash(x, y >> 2, 0x17);
      if (blade > 0.78) return (y & 3) === 0 ? 255 : 236;
      if (blade < 0.16) return 184;
      return clump > 0.6 ? 228 : clump < 0.25 ? 204 : neutral;
    }
    case "paving": {
      // 4×4 px slabs in a running bond with darker joints.
      const row = y >> 2;
      const shifted = x + (row & 1) * 2;
      if ((y & 3) === 0 || (shifted & 3) === 0) return 188;
      const slab = hash(shifted >> 2, row, 0x2f);
      return slab > 0.66 ? 232 : slab < 0.33 ? 210 : neutral;
    }
    case "gravel":
      if (fine > 0.8) return 255;
      if (fine < 0.2) return 175;
      return clump > 0.5 ? 236 : 207;
    case "asphalt":
      if (fine > 0.9) return 248;
      if (fine < 0.12) return 196;
      return clump > 0.55 ? 226 : 214;
    case "roof":
      // Membrane sheets with a seam every 8 px and light weathering.
      if ((x & 7) === 0) return 200;
      if (fine > 0.92) return 240;
      return clump > 0.5 ? 226 : 214;
  }
}

/** Repeating multiplicative grain for flat building surfaces (C-18 art rule). */
export function createSurfaceGrainTexture(
  scene: Scene,
  kind: SurfaceGrainKind,
): RawTexture {
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const value = tone(kind, x, y);
      pixels.set([value, value, value, 255], (y * size + x) * 4);
    }
  }
  const texture = RawTexture.CreateRGBATexture(
    pixels,
    size,
    size,
    scene,
    true,
    false,
    Texture.NEAREST_NEAREST_MIPNEAREST,
  );
  texture.name = `surface-grain-${kind}`;
  texture.wrapU = Texture.WRAP_ADDRESSMODE;
  texture.wrapV = Texture.WRAP_ADDRESSMODE;
  texture.level = 255 / neutral;
  return texture;
}

export function createSurfaceGrainAtlas(
  scene: Scene,
  layers: readonly SurfaceGrainAtlasLayer[],
  spanCells: number,
): SurfaceGrainAtlas {
  if (
    layers.length === 0 ||
    !Number.isSafeInteger(spanCells) ||
    spanCells <= 0
  ) {
    throw new RangeError("Surface-grain atlas dimensions must be positive.");
  }
  const width = spanCells * size;
  const height = width * layers.length;
  const diffusePixels = new Uint8Array(width * height * 4);
  const emissivePixels = new Uint8Array(width * height * 4);
  const specularPixels = new Uint8Array(width * height * 4);
  for (const [layerIndex, layer] of layers.entries()) {
    for (let y = 0; y < width; y++) {
      for (let x = 0; x < width; x++) {
        const toneValue = layer.kind
          ? tone(layer.kind, x % size, y % size)
          : neutral;
        const offset = (layerIndex * width * width + y * width + x) * 4;
        diffusePixels.set([toneValue, toneValue, toneValue, 255], offset);
        emissivePixels.set(
          [
            Math.round(layer.emissive[0] * 255),
            Math.round(layer.emissive[1] * 255),
            Math.round(layer.emissive[2] * 255),
            255,
          ],
          offset,
        );
        specularPixels.set(
          [
            Math.round(layer.specular[0] * 255),
            Math.round(layer.specular[1] * 255),
            Math.round(layer.specular[2] * 255),
            255,
          ],
          offset,
        );
      }
    }
  }
  const createAtlasTexture = (
    name: string,
    pixels: Uint8Array,
    level: number,
  ): RawTexture => {
    const texture = RawTexture.CreateRGBATexture(
      pixels,
      width,
      height,
      scene,
      false,
      false,
      Texture.NEAREST_SAMPLINGMODE,
    );
    texture.name = name;
    texture.wrapU = Texture.CLAMP_ADDRESSMODE;
    texture.wrapV = Texture.CLAMP_ADDRESSMODE;
    texture.level = level;
    return texture;
  };
  return {
    diffuse: createAtlasTexture(
      "building-lod1-diffuse-atlas",
      diffusePixels,
      255 / neutral,
    ),
    emissive: createAtlasTexture(
      "building-lod1-emissive-atlas",
      emissivePixels,
      1,
    ),
    specular: createAtlasTexture(
      "building-lod1-specular-atlas",
      specularPixels,
      1,
    ),
  };
}

/** Picks the grain pattern from a lot material id such as `grass` or `paving_stone`. */
export function lotGrainKind(material: string): SurfaceGrainKind {
  return material === "gravel" ? "gravel" : lotSurfaceKind(material);
}
