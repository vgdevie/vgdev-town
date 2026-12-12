import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { SceneLoader } from "@babylonjs/core/Loading/sceneLoader.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";

interface PreviewMaterials {
  roofColors: Record<string, [number, number, number]>;
  detailColor: [number, number, number];
}

export interface BuildingPreviewLayout {
  center: Vector3;
  width: number;
  height: number;
  depth: number;
}

function isPreviewMaterials(value: unknown): value is PreviewMaterials {
  if (
    typeof value !== "object" ||
    value === null ||
    !("roofColors" in value) ||
    !("detailColor" in value)
  ) {
    return false;
  }
  const roofColors = value.roofColors;
  const detailColor = value.detailColor;
  const isRgb = (color: unknown) =>
    Array.isArray(color) &&
    color.length === 3 &&
    color.every(
      (component) =>
        typeof component === "number" &&
        Number.isInteger(component) &&
        component >= 0 &&
        component <= 255,
    );
  return (
    typeof roofColors === "object" &&
    roofColors !== null &&
    Object.values(roofColors).every(isRgb) &&
    isRgb(detailColor)
  );
}

async function loadPreviewMaterials(assetDirectory: string) {
  const response = await fetch(`${assetDirectory}/preview.json`);
  if (!response.ok) {
    throw new Error(
      `Could not load building preview metadata: ${response.status}`,
    );
  }
  const value: unknown = await response.json();
  if (!isPreviewMaterials(value)) {
    throw new Error("Building preview metadata is invalid.");
  }
  return value;
}

function colorFromRgb([red, green, blue]: readonly number[]): Color3 {
  return new Color3(red / 255, green / 255, blue / 255);
}

export async function createBuildingPreview(
  scene: Scene,
  assetDirectory: string,
): Promise<BuildingPreviewLayout> {
  await import("@babylonjs/loaders/glTF/index.js");
  const [metadata, imported] = await Promise.all([
    loadPreviewMaterials(assetDirectory),
    SceneLoader.ImportMeshAsync("", `${assetDirectory}/`, "model.glb", scene),
  ]);
  const facadeTexture = new Texture(
    `${assetDirectory}/albedo.png`,
    scene,
    false,
    false,
    Texture.NEAREST_SAMPLINGMODE,
  );
  const emissiveTexture = new Texture(
    `${assetDirectory}/emissive.png`,
    scene,
    false,
    false,
    Texture.NEAREST_SAMPLINGMODE,
  );
  const facadeMaterial = new StandardMaterial(
    "building-facade-material",
    scene,
  );
  facadeMaterial.diffuseTexture = facadeTexture;
  facadeMaterial.emissiveTexture = emissiveTexture;
  facadeMaterial.emissiveColor = new Color3(
    GAME_CONSTANTS.debug.buildingPreviewEmissiveIntensity,
    GAME_CONSTANTS.debug.buildingPreviewEmissiveIntensity,
    GAME_CONSTANTS.debug.buildingPreviewEmissiveIntensity,
  );
  facadeMaterial.useAlphaFromDiffuseTexture = true;
  const detailMaterial = new StandardMaterial(
    "building-detail-material",
    scene,
  );
  detailMaterial.diffuseColor = colorFromRgb(metadata.detailColor);

  const roofMaterials = new Map<string, StandardMaterial>();
  const meshes = imported.meshes.filter(
    (mesh): mesh is AbstractMesh => mesh.getTotalVertices() > 0,
  );
  if (meshes.length === 0) {
    throw new Error("Building GLB contains no renderable meshes.");
  }
  let minimum = new Vector3(Infinity, Infinity, Infinity);
  let maximum = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const mesh of meshes) {
    mesh.computeWorldMatrix(true);
    const bounds = mesh.getBoundingInfo().boundingBox;
    minimum = Vector3.Minimize(minimum, bounds.minimumWorld);
    maximum = Vector3.Maximize(maximum, bounds.maximumWorld);
    mesh.isPickable = false;
    if (mesh.name.includes("_walls") || mesh.name.includes("_plinth")) {
      mesh.material = facadeMaterial;
      continue;
    }
    const roofMatch = /^mass_(.+)_roof/.exec(mesh.name);
    if (roofMatch) {
      const massId = roofMatch[1];
      let material = roofMaterials.get(massId);
      if (!material) {
        material = new StandardMaterial(`building-roof-${massId}`, scene);
        const color = metadata.roofColors[massId];
        material.diffuseColor = color
          ? colorFromRgb(color)
          : colorFromRgb(metadata.detailColor);
        roofMaterials.set(massId, material);
      }
      mesh.material = material;
      continue;
    }
    mesh.material = detailMaterial;
  }

  const center = minimum.add(maximum).scale(0.5);
  const hemispheric = new HemisphericLight(
    "building-preview-hemispheric",
    new Vector3(0, 1, 0),
    scene,
  );
  hemispheric.intensity =
    GAME_CONSTANTS.debug.buildingPreviewHemisphericLightIntensity;
  const directional = new DirectionalLight(
    "building-preview-directional",
    new Vector3(-1, -2, 1),
    scene,
  );
  directional.intensity =
    GAME_CONSTANTS.debug.buildingPreviewDirectionalLightIntensity;
  return {
    center,
    width: maximum.x - minimum.x,
    height: maximum.y - minimum.y,
    depth: maximum.z - minimum.z,
  };
}
