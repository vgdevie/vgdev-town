/** Composes road atlas textures and creates road materials, including level muting. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  roadAtlasLayout,
  sidewalkIndex,
  type RoadGeometry,
  type RoadLevelGroup,
} from "../streaming/road-geometry";
import { setInfoRole } from "./info-white";
import { attachInfoData } from "./info-layers/data-store";
import type { TerrainArt } from "./terrain-material";
import { receiveTerrainShadows } from "./terrain-shadows";

class MutedRoadPlugin extends MaterialPluginBase {
  constructor(material: StandardMaterial) {
    super(
      material,
      "muted-road",
      GAME_CONSTANTS.graphics.shadowPluginPriority + 1,
      {},
      true,
      true,
    );
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override getCustomCode(
    type: string,
    language: ShaderLanguage,
  ): Record<string, string> | null {
    if (type !== "fragment") return null;
    return {
      CUSTOM_FRAGMENT_BEFORE_FOG:
        language === ShaderLanguage.WGSL
          ? "let roadGray = (color.r + color.g + color.b) / 3.; color = vec4f(vec3f(roadGray), color.a);\n"
          : "float roadGray = (color.r + color.g + color.b) / 3.; color.rgb = vec3(roadGray);\n",
    };
  }
}

export function muteRoadMaterial(material: StandardMaterial): void {
  material.alpha = GAME_CONSTANTS.roads.roadOtherLevelOpacity;
  material.transparencyMode = StandardMaterial.MATERIAL_ALPHABLEND;
  material.useAlphaFromDiffuseTexture = true;
  new MutedRoadPlugin(material);
}

export function setRoadLevelMaterialIndices(
  subMeshes: readonly { materialIndex: number }[],
  groups: readonly RoadLevelGroup[],
  selectedLevel: number,
): void {
  if (subMeshes.length !== groups.length) {
    throw new Error("Road level groups do not match mesh submeshes.");
  }
  groups.forEach((group, index) => {
    subMeshes[index].materialIndex =
      selectedLevel === 0 || (group.levelMask & (1 << selectedLevel)) !== 0
        ? 0
        : 1;
  });
}

export function sidewalkTilePixels(palette: Uint8Array): Uint8Array {
  const width = GAME_CONSTANTS.grid.texturePixelsPerTile;
  const indices = new Uint8Array(width * width);
  for (let i = 0; i < indices.length; i++)
    indices[i] = sidewalkIndex(i % width, Math.floor(i / width));
  return composeSurfacePixels(indices, palette, 0, 0, width);
}

export function composeRoadTexture(
  textureIndices: Uint8Array,
  palette: Uint8Array,
  cx: number,
  cz: number,
): Uint8Array {
  const width =
    GAME_CONSTANTS.grid.tilesPerChunkEdge *
    GAME_CONSTANTS.grid.texturePixelsPerTile;
  // Несколько слоёв атласа (мосты разных уровней на одном тайле, M5-14)
  // лежат друг над другом по v.
  if (
    textureIndices.length === 0 ||
    textureIndices.length % (width * width) !== 0
  ) {
    throw new Error("Road texture dimensions do not match a chunk.");
  }
  return composeSurfacePixels(textureIndices, palette, cx, cz, width);
}

function composeSurfacePixels(
  textureIndices: Uint8Array,
  palette: Uint8Array,
  cx: number,
  cz: number,
  width: number,
): Uint8Array {
  if (palette.length !== GAME_CONSTANTS.palette.coreColorCount * 4)
    throw new Error("Road palette dimensions are invalid.");
  const pixels = new Uint8Array(textureIndices.length * 4);
  const style = GAME_CONSTANTS.roads;
  const transparent: number[] = [];
  for (let index = 0; index < textureIndices.length; index++) {
    const paletteIndex = textureIndices[index];
    if (paletteIndex === style.meshTransparentTextureIndex) {
      const emptyOffset = style.meshEmptyPaletteIndex * 4;
      pixels.set(palette.subarray(emptyOffset, emptyOffset + 3), index * 4);
      transparent.push(index);
      continue;
    }
    if (paletteIndex >= GAME_CONSTANTS.palette.coreColorCount) {
      throw new Error(`Unknown road palette index: ${paletteIndex}.`);
    }
    const paletteOffset = paletteIndex * 4;
    pixels.set(palette.subarray(paletteOffset, paletteOffset + 4), index * 4);
    if (
      paletteIndex === style.meshAsphaltPaletteIndex ||
      paletteIndex === style.meshRegionalAsphaltPaletteIndex ||
      paletteIndex === style.meshHighwayAsphaltPaletteIndex ||
      paletteIndex === style.meshSidewalkPaletteIndex ||
      paletteIndex === style.meshSidewalkJointPaletteIndex ||
      paletteIndex === style.meshCurbPaletteIndex
    ) {
      const x = (index % width) + cx * width;
      const z = (Math.floor(index / width) % width) + cz * width;
      let hash =
        Math.imul(x, GAME_CONSTANTS.terrain.surfaceTintHashTxMultiplier) ^
        Math.imul(z, GAME_CONSTANTS.terrain.surfaceTintHashTzMultiplier);
      hash = Math.imul(
        hash ^ (hash >>> GAME_CONSTANTS.terrain.surfaceTintHashMixShift),
        GAME_CONSTANTS.terrain.surfaceTintHashMixMultiplier,
      );
      const noise =
        (((hash ^
          (hash >>> GAME_CONSTANTS.terrain.surfaceTintHashFinalShift)) >>>
          0) %
          style.meshSurfaceNoiseModulus) -
        Math.floor(style.meshSurfaceNoiseModulus / 2);
      const gray = Math.round(
        (pixels[index * 4] + pixels[index * 4 + 1] + pixels[index * 4 + 2]) / 3,
      );
      for (let channel = 0; channel < 3; channel++)
        pixels[index * 4 + channel] = Math.max(
          0,
          Math.min(255, gray + noise * style.meshSurfaceNoiseAmplitude),
        );
    }
  }
  bleedTransparentColors(textureIndices, pixels, transparent, width);
  const layers = textureIndices.length / (width * width);
  const { gutter, stride, rows } = roadAtlasLayout(layers);
  if (gutter === 0) return pixels;
  // Поля между слоями — копии крайних строк своего слоя (см. roadAtlasLayout).
  const rowBytes = width * 4;
  const padded = new Uint8Array(rows * rowBytes);
  for (let layer = 0; layer < layers; layer++) {
    const source = layer * width * rowBytes;
    const start = (layer * stride + gutter) * rowBytes;
    padded.set(pixels.subarray(source, source + width * rowBytes), start);
    const first = pixels.subarray(source, source + rowBytes);
    const last = pixels.subarray(
      source + (width - 1) * rowBytes,
      source + width * rowBytes,
    );
    for (let row = 0; row < gutter; row++) {
      padded.set(first, (layer * stride + row) * rowBytes);
      padded.set(last, (layer * stride + gutter + width + row) * rowBytes);
    }
  }
  return padded;
}

// Прозрачные тексели стыков берут RGB ближайшего покрытия: иначе мипмапы
// подмешивают цвет пустого индекса в кромки срезов и дают тёмные точки.
function bleedTransparentColors(
  textureIndices: Uint8Array,
  pixels: Uint8Array,
  transparent: readonly number[],
  width: number,
): void {
  if (transparent.length === 0) return;
  const style = GAME_CONSTANTS.roads;
  const filled = new Uint8Array(textureIndices.length);
  const layer = width * width;
  let queue: number[] = [];
  for (const index of transparent) {
    const x = index % width;
    for (const neighbour of [
      index - 1,
      index + 1,
      index - width,
      index + width,
    ]) {
      if (
        neighbour < 0 ||
        neighbour >= textureIndices.length ||
        Math.abs((neighbour % width) - x) > 1 ||
        Math.floor(neighbour / layer) !== Math.floor(index / layer)
      )
        continue;
      const value = textureIndices[neighbour];
      if (
        value !== style.meshTransparentTextureIndex &&
        value !== style.meshEmptyPaletteIndex
      ) {
        pixels.copyWithin(index * 4, neighbour * 4, neighbour * 4 + 3);
        filled[index] = 1;
        queue.push(index);
        break;
      }
    }
  }
  while (queue.length > 0) {
    const next: number[] = [];
    for (const index of queue) {
      const x = index % width;
      for (const neighbour of [
        index - 1,
        index + 1,
        index - width,
        index + width,
      ]) {
        if (
          neighbour < 0 ||
          neighbour >= textureIndices.length ||
          Math.abs((neighbour % width) - x) > 1 ||
          Math.floor(neighbour / layer) !== Math.floor(index / layer) ||
          filled[neighbour] ||
          textureIndices[neighbour] !== style.meshTransparentTextureIndex
        )
          continue;
        pixels.copyWithin(neighbour * 4, index * 4, index * 4 + 3);
        filled[neighbour] = 1;
        next.push(neighbour);
      }
    }
    queue = next;
  }
}

export function createRoadMaterial(
  scene: Scene,
  name: string,
  geometry: RoadGeometry,
  art: TerrainArt,
  filter: "pixel" | "smooth",
  anisotropy: number,
  cx: number,
  cz: number,
): {
  material: StandardMaterial;
  mutedMaterial: StandardMaterial;
  texture: RawTexture;
} {
  const width =
    GAME_CONSTANTS.grid.tilesPerChunkEdge *
    GAME_CONSTANTS.grid.texturePixelsPerTile;
  const pixels = composeRoadTexture(
    geometry.textureIndices,
    art.palette,
    cx,
    cz,
  );
  const texture = RawTexture.CreateRGBATexture(
    pixels,
    width,
    pixels.length / (width * 4),
    scene,
    true,
    false,
    filter === "pixel"
      ? Texture.NEAREST_LINEAR_MIPLINEAR
      : Texture.TRILINEAR_SAMPLINGMODE,
  );
  texture.name = `${name}-texture`;
  texture.wrapU = Texture.CLAMP_ADDRESSMODE;
  texture.wrapV = Texture.CLAMP_ADDRESSMODE;
  texture.anisotropicFilteringLevel = anisotropy;
  // Альфа-тест только там, где срезы и наложения стыков (M4-46): остальные чанки непрозрачны.
  texture.hasAlpha = geometry.textureIndices.includes(
    GAME_CONSTANTS.roads.meshTransparentTextureIndex,
  );
  const createMaterial = (materialName: string) => {
    const material = new StandardMaterial(materialName, scene);
    material.diffuseTexture = texture;
    material.emissiveTexture = texture;
    material.emissiveColor = Color3.White();
    material.specularColor = Color3.Black();
    setInfoRole(material, "road");
    receiveTerrainShadows(material, true);
    attachInfoData(material, { kind: "field", cx, cz });
    return material;
  };
  const material = createMaterial(name);
  const mutedMaterial = createMaterial(`${name}-muted`);
  muteRoadMaterial(mutedMaterial);
  return { material, mutedMaterial, texture };
}
