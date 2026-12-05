import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { RoadGeometry } from "../streaming/road-geometry";
import type { RoadLevelGroup } from "../streaming/road-geometry";
import type { TerrainArt } from "./terrain-material";
import { receiveTerrainShadows } from "./terrain-shadows";

export function roadLevelMaterialIndex(
  levelMask: number,
  selectedLevel: number,
): 0 | 1 {
  return selectedLevel === 0 || (levelMask & (1 << selectedLevel)) !== 0
    ? 0
    : 1;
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
    subMeshes[index].materialIndex = roadLevelMaterialIndex(
      group.levelMask,
      selectedLevel,
    );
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
  mutedTexture: RawTexture;
} {
  const width =
    GAME_CONSTANTS.grid.tilesPerChunkEdge *
    GAME_CONSTANTS.grid.texturePixelsPerTile;
  if (geometry.textureIndices.length !== width * width) {
    throw new Error("Road texture dimensions do not match a chunk.");
  }
  const pixels = new Uint8Array(width * width * 4);
  const mutedPixels = new Uint8Array(width * width * 4);
  for (let index = 0; index < geometry.textureIndices.length; index++) {
    const paletteIndex = geometry.textureIndices[index];
    if (paletteIndex >= GAME_CONSTANTS.palette.coreColorCount) {
      throw new Error(`Unknown road palette index: ${paletteIndex}.`);
    }
    const paletteOffset = paletteIndex * 4;
    const pixelOffset = index * 4;
    const red = art.palette[paletteOffset];
    const green = art.palette[paletteOffset + 1];
    const blue = art.palette[paletteOffset + 2];
    const alpha = art.palette[paletteOffset + 3];
    pixels.set([red, green, blue, alpha], pixelOffset);
    const gray = Math.round((red + green + blue) / 3);
    mutedPixels.set([gray, gray, gray, alpha], pixelOffset);
  }
  const samplingMode =
    filter === "pixel"
      ? Texture.NEAREST_LINEAR_MIPLINEAR
      : Texture.TRILINEAR_SAMPLINGMODE;
  const createTexture = (data: Uint8Array, textureName: string) => {
    const result = RawTexture.CreateRGBATexture(
      data,
      width,
      width,
      scene,
      true,
      false,
      samplingMode,
    );
    result.name = textureName;
    result.wrapU = Texture.CLAMP_ADDRESSMODE;
    result.wrapV = Texture.CLAMP_ADDRESSMODE;
    result.anisotropicFilteringLevel = anisotropy;
    return result;
  };
  const texture = createTexture(pixels, `${name}-texture`);
  const mutedTexture = createTexture(mutedPixels, `${name}-muted-texture`);
  const createMaterial = (map: RawTexture, materialName: string) => {
    const result = new StandardMaterial(materialName, scene);
    result.diffuseTexture = map;
    result.emissiveTexture = map;
    result.emissiveColor = Color3.White();
    result.specularColor = Color3.Black();
    receiveTerrainShadows(result, true);
    return result;
  };
  const material = createMaterial(texture, name);
  const mutedMaterial = createMaterial(mutedTexture, `${name}-muted`);
  mutedMaterial.alpha = GAME_CONSTANTS.roads.roadOtherLevelOpacity;
  mutedMaterial.transparencyMode = StandardMaterial.MATERIAL_ALPHABLEND;
  return { material, mutedMaterial, texture, mutedTexture };
}
