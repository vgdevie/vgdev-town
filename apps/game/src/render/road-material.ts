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

export function createRoadMaterial(
  scene: Scene,
  name: string,
  geometry: RoadGeometry,
  art: TerrainArt,
  filter: "pixel" | "smooth",
  anisotropy: number,
): {
  material: StandardMaterial;
  mutedMaterial: StandardMaterial;
  texture: RawTexture;
} {
  const width =
    GAME_CONSTANTS.grid.tilesPerChunkEdge *
    GAME_CONSTANTS.grid.texturePixelsPerTile;
  if (geometry.textureIndices.length !== width * width) {
    throw new Error("Road texture dimensions do not match a chunk.");
  }
  const pixels = new Uint8Array(width * width * 4);
  for (let index = 0; index < geometry.textureIndices.length; index++) {
    const paletteIndex = geometry.textureIndices[index];
    if (paletteIndex >= GAME_CONSTANTS.palette.coreColorCount) {
      throw new Error(`Unknown road palette index: ${paletteIndex}.`);
    }
    const paletteOffset = paletteIndex * 4;
    pixels.set(
      art.palette.subarray(paletteOffset, paletteOffset + 4),
      index * 4,
    );
  }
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
