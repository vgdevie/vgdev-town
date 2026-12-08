import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { RoadGeometry, RoadLevelGroup } from "../streaming/road-geometry";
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

export function composeRoadTexture(
  textureIndices: Uint8Array,
  palette: Uint8Array,
  cx: number,
  cz: number,
): Uint8Array {
  const width =
    GAME_CONSTANTS.grid.tilesPerChunkEdge *
    GAME_CONSTANTS.grid.texturePixelsPerTile;
  if (textureIndices.length !== width * width) {
    throw new Error("Road texture dimensions do not match a chunk.");
  }
  if (palette.length !== GAME_CONSTANTS.palette.coreColorCount * 4)
    throw new Error("Road palette dimensions are invalid.");
  const pixels = new Uint8Array(width * width * 4);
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
      const z = Math.floor(index / width) + cz * width;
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
  return pixels;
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
        Math.abs((neighbour % width) - x) > 1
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
    width,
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
    receiveTerrainShadows(material, true);
    return material;
  };
  const material = createMaterial(name);
  const mutedMaterial = createMaterial(`${name}-muted`);
  muteRoadMaterial(mutedMaterial);
  return { material, mutedMaterial, texture };
}
