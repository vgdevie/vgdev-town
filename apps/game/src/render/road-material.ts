import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { RoadGeometry } from "../streaming/road-geometry";
import type { TerrainArt } from "./terrain-material";
import { receiveTerrainShadows } from "./terrain-shadows";

export function createRoadMaterial(
  scene: Scene,
  name: string,
  geometry: RoadGeometry,
  art: TerrainArt,
  filter: "pixel" | "smooth",
  anisotropy: number,
): {
  material: StandardMaterial;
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
  const material = new StandardMaterial(name, scene);
  material.diffuseTexture = texture;
  material.emissiveTexture = texture;
  material.emissiveColor = Color3.White();
  material.specularColor = Color3.Black();
  receiveTerrainShadows(material, true);
  return { material, texture };
}
