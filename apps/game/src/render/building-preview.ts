import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { SceneLoader } from "@babylonjs/core/Loading/sceneLoader.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { createTreeTemplate } from "../streaming/vegetation";
import { createVehicleModel } from "./vehicle-renderer";

type Rgb = [number, number, number];
type Side = "n" | "e" | "s" | "w";
type PointPx = [number, number, number];

interface PreviewMaterials {
  roofColors: Record<string, Rgb>;
  detailColor: Rgb;
  lotColors?: Record<string, Rgb>;
  markingColor?: Rgb;
  trees?: { id: string; pos_px: PointPx }[];
  vehicles?: { model: string; pos_px: PointPx; heading: Side }[];
}

/** Description-space direction (x, z) of each side; +z is north. */
const sideDirections: Record<Side, readonly [number, number]> = {
  n: [0, 1],
  e: [1, 0],
  s: [0, -1],
  w: [-1, 0],
};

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
  const isPoint = (point: unknown) =>
    Array.isArray(point) &&
    point.length === 3 &&
    point.every((component) => Number.isFinite(component));
  const lotColors = "lotColors" in value ? value.lotColors : {};
  const markingColor = "markingColor" in value ? value.markingColor : [0, 0, 0];
  const trees = "trees" in value ? value.trees : [];
  const vehicles = "vehicles" in value ? value.vehicles : [];
  return (
    typeof roofColors === "object" &&
    roofColors !== null &&
    Object.values(roofColors).every(isRgb) &&
    isRgb(detailColor) &&
    typeof lotColors === "object" &&
    lotColors !== null &&
    Object.values(lotColors).every(isRgb) &&
    isRgb(markingColor) &&
    Array.isArray(trees) &&
    trees.every((tree: { pos_px?: unknown }) => isPoint(tree.pos_px)) &&
    Array.isArray(vehicles) &&
    vehicles.every(
      (vehicle: { model?: unknown; pos_px?: unknown; heading?: unknown }) =>
        typeof vehicle.model === "string" &&
        isPoint(vehicle.pos_px) &&
        typeof vehicle.heading === "string" &&
        vehicle.heading in sideDirections,
    )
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
  const lotMaterials = new Map<string, StandardMaterial>();
  const lotMaterial = (name: string, color: Rgb) => {
    let material = lotMaterials.get(name);
    if (!material) {
      material = new StandardMaterial(`building-${name}`, scene);
      material.diffuseColor = colorFromRgb(color);
      material.specularColor = Color3.Black();
      lotMaterials.set(name, material);
    }
    return material;
  };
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
    if (mesh.name === "lot_marking") {
      mesh.material = lotMaterial(
        mesh.name,
        metadata.markingColor ?? [0, 0, 0],
      );
      continue;
    }
    const lotMatch = /^lot_(.+)$/.exec(mesh.name);
    if (lotMatch) {
      const color = metadata.lotColors?.[lotMatch[1]];
      mesh.material = lotMaterial(mesh.name, color ?? metadata.detailColor);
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

  placeLotProps(scene, imported.meshes[0], metadata);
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

/** Places lot trees and parked vehicles given in description pixels relative to the GLB root. */
function placeLotProps(
  scene: Scene,
  root: AbstractMesh,
  metadata: PreviewMaterials,
): void {
  const metersPerPixel = GAME_CONSTANTS.grid.metersPerPixel;
  root.computeWorldMatrix(true);
  const world = root.getWorldMatrix();
  const toWorld = ([x, y, z]: PointPx) =>
    Vector3.TransformCoordinates(
      new Vector3(-x * metersPerPixel, y * metersPerPixel, z * metersPerPixel),
      world,
    );
  if (metadata.trees?.length) {
    const template = createTreeTemplate(scene);
    for (const [index, tree] of metadata.trees.entries()) {
      const mesh = template.clone(`building-lot-tree-${index}`);
      mesh.setEnabled(true);
      mesh.isVisible = true;
      mesh.position.copyFrom(toWorld(tree.pos_px));
    }
  }
  const templates = new Map<string, Mesh>();
  for (const [index, vehicle] of (metadata.vehicles ?? []).entries()) {
    let template = templates.get(vehicle.model);
    if (!template) {
      template = createVehicleModel(scene, vehicle.model);
      templates.set(vehicle.model, template);
    }
    const mesh = template.clone(`building-lot-vehicle-${index}`);
    mesh.setEnabled(true);
    mesh.position.copyFrom(toWorld(vehicle.pos_px));
    const [dx, dz] = sideDirections[vehicle.heading];
    const direction = Vector3.TransformNormal(new Vector3(-dx, 0, dz), world);
    mesh.rotation.y = Math.atan2(direction.x, direction.z);
  }
}
