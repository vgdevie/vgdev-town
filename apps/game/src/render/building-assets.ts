/** Shared loading of generated building assets: metadata, materials and lot props. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Material } from "@babylonjs/core/Materials/material.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type {
  LotCatalogPropOutput,
  LotParkingOutput,
} from "@vgdev/building-gen/lot";
import {
  isBlenderProp,
  isEffectOnlyProp,
  propCatalogEntry,
} from "../../../../assets/props/catalog.mts";
import { createTreeTemplate } from "../streaming/vegetation";
import { createPropModel } from "./prop-model";
import { PropEffects, propNight } from "./prop-effects";
import {
  createSurfaceGrainAtlas,
  createSurfaceGrainTexture,
  lotGrainKind,
  type SurfaceGrainAtlasLayer,
  type SurfaceGrainKind,
} from "./surface-grain";
import { sidewalkTilePixels } from "./road-material";
import { flatGrassTilePixels, sharedTerrainArt } from "./terrain-material";
import { receiveTerrainShadows } from "./terrain-shadows";
import { createTreeFoliageTexture, treeFoliageUvs } from "./tree-foliage";
import { createVehicleModel } from "./vehicle-renderer";
import { vehiclePaint, vehicleShapeIndex } from "./vehicle-models";

export type Rgb = [number, number, number];
export type Side = "n" | "e" | "s" | "w";
export type PointPx = [number, number, number];

export interface BuildingMetadata {
  roofColors: Record<string, Rgb>;
  detailColor: Rgb;
  lotColors?: Record<string, Rgb>;
  markingColor?: Rgb;
  trees?: { id: string; pos_px: PointPx }[];
  props?: LotCatalogPropOutput[];
  vehicles?: { model: string; pos_px: PointPx; heading: Side }[];
  parking?: LotParkingOutput[];
}

/** Description-space direction (x, z) of each side; +z is north. */
export const sideDirections: Record<Side, readonly [number, number]> = {
  n: [0, 1],
  e: [1, 0],
  s: [0, -1],
  w: [-1, 0],
};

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
const isSide = (side: unknown) =>
  typeof side === "string" && Object.hasOwn(sideDirections, side);

function isCatalogProp(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "asset" in value &&
    typeof value.asset === "string" &&
    propCatalogEntry(value.asset) !== undefined &&
    "pos_px" in value &&
    isPoint(value.pos_px) &&
    "heading" in value &&
    isSide(value.heading)
  );
}

function isParking(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const parking = value as Partial<Record<keyof LotParkingOutput, unknown>>;
  return (
    typeof parking.id === "string" &&
    (parking.vehicle_class === "car" ||
      parking.vehicle_class === "truck" ||
      parking.vehicle_class === "bus") &&
    typeof parking.occupancy === "number" &&
    parking.occupancy >= 0 &&
    parking.occupancy <= 1 &&
    Array.isArray(parking.stalls) &&
    parking.stalls.every(
      (stall: { pos_px?: unknown; heading?: unknown }) =>
        isPoint(stall.pos_px) && isSide(stall.heading),
    )
  );
}

export function isBuildingMetadata(value: unknown): value is BuildingMetadata {
  if (
    typeof value !== "object" ||
    value === null ||
    !("roofColors" in value) ||
    !("detailColor" in value)
  ) {
    return false;
  }
  const roofColors = value.roofColors;
  const lotColors = "lotColors" in value ? value.lotColors : {};
  const markingColor = "markingColor" in value ? value.markingColor : [0, 0, 0];
  const trees = "trees" in value ? value.trees : [];
  const props = "props" in value ? value.props : [];
  const vehicles = "vehicles" in value ? value.vehicles : [];
  const parking = "parking" in value ? value.parking : [];
  return (
    typeof roofColors === "object" &&
    roofColors !== null &&
    Object.values(roofColors).every(isRgb) &&
    isRgb(value.detailColor) &&
    typeof lotColors === "object" &&
    lotColors !== null &&
    Object.values(lotColors).every(isRgb) &&
    isRgb(markingColor) &&
    Array.isArray(trees) &&
    trees.every((tree: { pos_px?: unknown }) => isPoint(tree.pos_px)) &&
    Array.isArray(props) &&
    props.every(isCatalogProp) &&
    Array.isArray(vehicles) &&
    vehicles.every(
      (vehicle: { model?: unknown; pos_px?: unknown; heading?: unknown }) =>
        typeof vehicle.model === "string" &&
        isPoint(vehicle.pos_px) &&
        isSide(vehicle.heading),
    ) &&
    Array.isArray(parking) &&
    parking.every(isParking)
  );
}

export async function loadBuildingMetadata(
  assetDirectory: string,
): Promise<BuildingMetadata> {
  const response = await fetch(`${assetDirectory}/preview.json`);
  if (!response.ok) {
    throw new Error(`Could not load building metadata: ${response.status}`);
  }
  const value: unknown = await response.json();
  if (!isBuildingMetadata(value)) {
    throw new Error("Building metadata is invalid.");
  }
  return value;
}

function colorFromRgb([red, green, blue]: readonly number[]): Color3 {
  return new Color3(red / 255, green / 255, blue / 255);
}

function colorTuple(color: Color3): [number, number, number] {
  return [color.r, color.g, color.b];
}

/** Owns the materials of one building asset and assigns them by GLB mesh name. */
export class BuildingMaterials {
  private readonly textures: Texture[];
  private readonly facade: StandardMaterial;
  private readonly detail: StandardMaterial;
  private readonly named = new Map<string, StandardMaterial>();
  private readonly grains = new Map<SurfaceGrainKind, Texture>();
  private lod1Flat?: StandardMaterial;
  private lod1Facade?: StandardMaterial;
  private lod1Textures: Texture[] = [];
  /** Resolves when both textures have loaded; rejects when one fails. */
  private pending: Promise<void>;

  get ready(): Promise<void> {
    return this.pending;
  }

  constructor(
    private readonly scene: Scene,
    private readonly assetDirectory: string,
    private readonly metadata: BuildingMetadata,
    private readonly prefix = "building",
  ) {
    const loads: Promise<void>[] = [];
    const load = (file: string): Texture => {
      let texture!: Texture;
      loads.push(
        new Promise((resolve, reject) => {
          texture = new Texture(
            `${assetDirectory}/${file}`,
            scene,
            false,
            false,
            Texture.NEAREST_SAMPLINGMODE,
            () => resolve(),
            (message) =>
              reject(new Error(message ?? `Could not load texture ${file}`)),
          );
        }),
      );
      return texture;
    };
    const albedo = load("albedo.png");
    const emissive = load("emissive.png");
    this.textures = [albedo, emissive];
    this.pending = Promise.all(loads).then(() => undefined);
    this.facade = new StandardMaterial(`${prefix}-facade-material`, scene);
    this.facade.diffuseTexture = albedo;
    this.facade.emissiveTexture = emissive;
    const intensity = GAME_CONSTANTS.debug.buildingPreviewEmissiveIntensity;
    this.facade.emissiveColor = new Color3(intensity, intensity, intensity);
    // Alpha test keeps parapet cut-outs crisp and avoids the blended pass.
    this.facade.transparencyMode = Material.MATERIAL_ALPHATEST;
    this.facade.useAlphaFromDiffuseTexture = true;
    this.facade.specularColor.setAll(
      GAME_CONSTANTS.building.roofSpecularStrength,
    );
    this.detail = new StandardMaterial(`${prefix}-detail-material`, scene);
    this.detail.diffuseColor = colorFromRgb(metadata.detailColor);
    this.detail.specularColor.setAll(
      GAME_CONSTANTS.building.roofSpecularStrength,
    );
  }

  assign(mesh: AbstractMesh, inWorld = false): void {
    if (usesFacadeAtlas(mesh.name)) {
      mesh.material = this.facade;
      return;
    }
    if (mesh.name === "lot_marking") {
      mesh.material = this.flat(
        mesh.name,
        this.metadata.markingColor ?? [0, 0, 0],
        inWorld,
      );
      return;
    }
    const lotMatch = /^lot_(.+)$/.exec(mesh.name);
    const surface = lotMatch && lotGrainKind(lotMatch[1]);
    if (surface === "grass" || surface === "paving") {
      mesh.material = this.terrainLotMaterial(surface);
      projectTerrainUvs(mesh);
      return;
    }
    if (lotMatch) {
      mesh.material = this.flat(
        mesh.name,
        this.metadata.lotColors?.[lotMatch[1]] ?? this.metadata.detailColor,
        inWorld,
        lotGrainKind(lotMatch[1]),
      );
      projectGrainUvs(mesh);
      return;
    }
    const roofMatch = /^mass_(.+)_roof/.exec(mesh.name);
    if (roofMatch) {
      mesh.material = this.flat(
        `roof-${roofMatch[1]}`,
        this.metadata.roofColors[roofMatch[1]] ?? this.metadata.detailColor,
        false,
        "roof",
      );
      projectGrainUvs(mesh);
      return;
    }
    mesh.material = this.detail;
  }

  assignEmissiveOnly(meshes: readonly AbstractMesh[]): void {
    for (const material of [this.facade, this.detail]) {
      material.disableLighting = true;
      material.diffuseColor.setAll(0);
      material.emissiveColor.setAll(0);
      material.useEmissiveAsIllumination = true;
    }
    for (const mesh of meshes)
      mesh.material = usesFacadeAtlas(mesh.name) ? this.facade : this.detail;
  }

  optimizeLod1(
    root: TransformNode,
    meshes: readonly AbstractMesh[],
  ): { sourceMeshes: Mesh[]; mergedMeshes: Mesh[] } {
    const baked = meshes.every(
      (mesh) => mesh.name === "LOD1-facade" || mesh.name === "LOD1-surfaces",
    );
    if (meshes.length > 0 && baked) return this.useBakedLod1(meshes);
    if (meshes.length > 0) {
      console.warn(
        `[building-assets] ${this.assetDirectory} has no baked LOD1-facade/LOD1-surfaces pair; using the legacy merged LOD1 fallback.`,
      );
    }
    const facadeMeshes: Mesh[] = [];
    const flatMeshes: Mesh[] = [];
    for (const mesh of meshes) {
      if (!(mesh instanceof Mesh)) {
        throw new Error(`LOD1 mesh "${mesh.name}" cannot be merged.`);
      }
      const group = lod1MaterialGroup(mesh.name);
      if (group === "facade") {
        facadeMeshes.push(mesh);
      } else if (group === "surfaces") {
        flatMeshes.push(mesh);
      } else {
        throw new Error(
          `LOD1 mesh "${mesh.name}" has no supported material group.`,
        );
      }
    }
    if (facadeMeshes.length + flatMeshes.length === 0) {
      throw new Error("Building LOD1 has no geometry.");
    }

    const sourceMeshes = [...facadeMeshes, ...flatMeshes];
    let flatMaterial: StandardMaterial | undefined;
    if (flatMeshes.length > 0) {
      const { material, textures } = this.createLod1FlatMaterial(flatMeshes);
      this.lod1Flat = material;
      this.lod1Textures = textures;
      flatMaterial = material;
    }
    const mergedMeshes = mergeLod1MeshGroups(
      root,
      facadeMeshes,
      flatMeshes,
      this.facade,
      flatMaterial,
    );
    validateLod1MaterialBudget(mergedMeshes);
    return { sourceMeshes, mergedMeshes };
  }

  dispose(): void {
    for (const material of this.named.values()) material.dispose();
    this.facade.dispose();
    this.detail.dispose();
    this.lod1Flat?.dispose();
    this.lod1Facade?.dispose();
    for (const texture of this.textures) texture.dispose();
    for (const texture of this.grains.values()) texture.dispose();
    for (const texture of this.lod1Textures) texture.dispose();
  }

  /** Uses the LOD1 meshes baked by the generator: facade texture and vertex-coloured surfaces. */
  private useBakedLod1(meshes: readonly AbstractMesh[]): {
    sourceMeshes: Mesh[];
    mergedMeshes: Mesh[];
  } {
    const baked: Mesh[] = [];
    for (const mesh of meshes) {
      if (!(mesh instanceof Mesh)) {
        throw new Error(`LOD1 mesh "${mesh.name}" cannot be used.`);
      }
      if (mesh.name === "LOD1-facade") {
        mesh.material = this.bakedLod1Facade();
      } else {
        mesh.material = this.bakedLod1Surfaces();
        mesh.useVertexColors = true;
        mesh.hasVertexAlpha = false;
      }
      baked.push(mesh);
    }
    validateLod1MaterialBudget(baked);
    return { sourceMeshes: [], mergedMeshes: baked };
  }

  private bakedLod1Facade(): StandardMaterial {
    if (this.lod1Facade) return this.lod1Facade;
    const texture = new Texture(
      `${this.assetDirectory}/lod1_facade.png`,
      this.scene,
      false,
      false,
      Texture.NEAREST_SAMPLINGMODE,
    );
    this.lod1Textures.push(texture);
    const material = new StandardMaterial(
      `${this.prefix}-lod1-facade-material`,
      this.scene,
    );
    material.diffuseTexture = texture;
    material.transparencyMode = Material.MATERIAL_ALPHATEST;
    material.useAlphaFromDiffuseTexture = true;
    material.specularColor.setAll(GAME_CONSTANTS.building.roofSpecularStrength);
    this.lod1Facade = material;
    return material;
  }

  private bakedLod1Surfaces(): StandardMaterial {
    if (this.lod1Flat) return this.lod1Flat;
    const material = new StandardMaterial(
      `${this.prefix}-lod1-surfaces-material`,
      this.scene,
    );
    material.specularColor.setAll(0);
    this.lod1Flat = material;
    return material;
  }

  private createLod1FlatMaterial(meshes: readonly Mesh[]): {
    material: StandardMaterial;
    textures: Texture[];
  } {
    const entries = meshes.map((mesh) => {
      const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
      const normals = mesh.getVerticesData(VertexBuffer.NormalKind);
      const material = mesh.material;
      if (!positions || !normals || !(material instanceof StandardMaterial)) {
        throw new Error(
          `LOD1 surface "${mesh.name}" has invalid geometry or material.`,
        );
      }
      const uvs = treeFoliageUvs(positions, normals);
      const grain = surfaceGrainForMesh(mesh.name);
      return { mesh, positions, uvs, grain, material };
    });
    let minU = Infinity;
    let minV = Infinity;
    let maxU = -Infinity;
    let maxV = -Infinity;
    for (const { uvs } of entries) {
      for (let index = 0; index < uvs.length; index += 2) {
        minU = Math.min(minU, uvs[index]);
        minV = Math.min(minV, uvs[index + 1]);
        maxU = Math.max(maxU, uvs[index]);
        maxV = Math.max(maxV, uvs[index + 1]);
      }
    }
    const originU = Math.floor(minU);
    const originV = Math.floor(minV);
    const spanCells = Math.ceil(Math.max(maxU - originU, maxV - originV)) + 1;
    const layers: SurfaceGrainAtlasLayer[] = [];
    const layerIndices = new Map<string, number>();
    const entryLayers = new Map<Mesh, number>();
    for (const entry of entries) {
      const { material, grain } = entry;
      const key = JSON.stringify([
        grain,
        material.emissiveColor.asArray(),
        material.specularColor.asArray(),
      ]);
      let layer = layerIndices.get(key);
      if (layer === undefined) {
        layer = layers.length;
        layerIndices.set(key, layer);
        layers.push({
          kind: grain,
          emissive: colorTuple(material.emissiveColor),
          specular: colorTuple(material.specularColor),
        });
      }
      entryLayers.set(entry.mesh, layer);
    }
    for (const entry of entries) {
      const { mesh, material, positions, uvs } = entry;
      const layer = entryLayers.get(mesh);
      if (layer === undefined) {
        throw new Error(`LOD1 surface "${mesh.name}" has no atlas layer.`);
      }
      const mappedUvs = new Float32Array(uvs.length);
      for (let index = 0; index < uvs.length; index += 2) {
        mappedUvs[index] = (uvs[index] - originU) / spanCells;
        mappedUvs[index + 1] =
          (uvs[index + 1] - originV + layer * spanCells) /
          (spanCells * layers.length);
      }
      mesh.setVerticesData(VertexBuffer.UVKind, mappedUvs);
      const colors = new Float32Array((positions.length / 3) * 4);
      for (let index = 0; index < colors.length; index += 4) {
        colors[index] = material.diffuseColor.r;
        colors[index + 1] = material.diffuseColor.g;
        colors[index + 2] = material.diffuseColor.b;
        colors[index + 3] = 1;
      }
      mesh.setVerticesData(VertexBuffer.ColorKind, colors, false, 4);
      mesh.useVertexColors = true;
    }
    const atlas = createSurfaceGrainAtlas(this.scene, layers, spanCells);
    const material = new StandardMaterial(
      `${this.prefix}-lod1-surfaces-material`,
      this.scene,
    );
    material.diffuseTexture = atlas.diffuse;
    material.emissiveTexture = atlas.emissive;
    material.specularTexture = atlas.specular;
    material.diffuseColor = Color3.White();
    material.emissiveColor = Color3.White();
    material.specularColor = Color3.White();
    return {
      material,
      textures: [atlas.diffuse, atlas.emissive, atlas.specular],
    };
  }

  private terrainLotMaterial(surface: "grass" | "paving"): StandardMaterial {
    const name = `lot-terrain-${surface}`;
    let material = this.named.get(name);
    if (!material) {
      const tile = GAME_CONSTANTS.grid.texturePixelsPerTile;
      const texture = RawTexture.CreateRGBATexture(
        new Uint8Array(tile * tile * 4),
        tile,
        tile,
        this.scene,
        true,
        false,
        Texture.NEAREST_LINEAR_MIPLINEAR,
      );
      texture.name = `${this.prefix}-${name}`;
      texture.wrapU = Texture.WRAP_ADDRESSMODE;
      texture.wrapV = Texture.WRAP_ADDRESSMODE;
      this.textures.push(texture);
      const load = sharedTerrainArt().then((art) =>
        texture.update(
          surface === "grass"
            ? flatGrassTilePixels(art)
            : sidewalkTilePixels(art.palette),
        ),
      );
      this.pending = Promise.all([this.pending, load]).then(() => undefined);
      material = new StandardMaterial(`${this.prefix}-${name}`, this.scene);
      material.diffuseTexture = texture;
      material.emissiveTexture = texture;
      material.emissiveColor = Color3.White();
      material.specularColor = Color3.Black();
      receiveTerrainShadows(material, true);
      this.named.set(name, material);
    }
    return material;
  }

  private flat(
    name: string,
    color: Rgb,
    inWorld = false,
    grain?: SurfaceGrainKind,
  ): StandardMaterial {
    let material = this.named.get(name);
    if (!material) {
      material = new StandardMaterial(`${this.prefix}-${name}`, this.scene);
      material.diffuseColor = colorFromRgb(color);
      if (grain) {
        let texture = this.grains.get(grain);
        if (!texture) {
          texture = createSurfaceGrainTexture(this.scene, grain);
          this.grains.set(grain, texture);
        }
        material.diffuseTexture = texture;
      }
      if (inWorld) {
        material.emissiveColor = material.diffuseColor.scale(
          GAME_CONSTANTS.building.lotAmbientFraction,
        );
      }
      material.specularColor.setAll(
        grain === "roof" ? GAME_CONSTANTS.building.roofSpecularStrength : 0,
      );
      this.named.set(name, material);
    }
    return material;
  }
}

export function mergeLod1MeshGroups(
  root: TransformNode,
  facadeMeshes: readonly Mesh[],
  flatMeshes: readonly Mesh[],
  facadeMaterial: StandardMaterial,
  flatMaterial?: StandardMaterial,
): Mesh[] {
  const merged: Mesh[] = [];
  if (facadeMeshes.length > 0) {
    merged.push(
      mergeLod1MeshGroup(root, facadeMeshes, facadeMaterial, "facade"),
    );
  }
  if (flatMeshes.length > 0) {
    if (!flatMaterial) {
      throw new Error("Building LOD1 surfaces have no shared material.");
    }
    merged.push(mergeLod1MeshGroup(root, flatMeshes, flatMaterial, "surfaces"));
  }
  return merged;
}

export function validateLod1MaterialBudget(
  meshes: readonly AbstractMesh[],
): void {
  if (
    meshes.length > 2 ||
    meshes.some(
      (mesh) =>
        mesh.subMeshes.length > 1 ||
        !mesh.material ||
        mesh.material.getClassName() === "MultiMaterial",
    )
  ) {
    throw new Error(
      `Building LOD1 exceeds its two-material budget (${meshes.length} meshes).`,
    );
  }
}

/**
 * Merges static LOD0 meshes that share a material, so one building costs a few
 * draw calls that instancing then shares across every copy of the asset.
 * Lot surfaces stay apart because they never cast shadows.
 */
export function mergeLod0Meshes(
  root: TransformNode,
  meshes: readonly Mesh[],
): { sourceMeshes: Mesh[]; mergedMeshes: Mesh[] } {
  const groups = new Map<string, Mesh[]>();
  for (const mesh of meshes) {
    if (mesh.getChildren().length > 0 || !mesh.material) continue;
    const key = [
      mesh.material.uniqueId,
      mesh.name.startsWith("lot_"),
      mesh.sideOrientation,
      mesh.useVertexColors,
      mesh.hasVertexAlpha,
      mesh.getVerticesDataKinds().sort().join(),
    ].join("|");
    const group = groups.get(key);
    if (group) group.push(mesh);
    else groups.set(key, [mesh]);
  }
  const sourceMeshes: Mesh[] = [];
  const mergedMeshes: Mesh[] = [];
  for (const group of groups.values()) {
    // Babylon bakes a mirrored single mesh without flipping its faces.
    if (group.length < 2) continue;
    const { useVertexColors, hasVertexAlpha } = group[0];
    const lot = group[0].name.startsWith("lot_");
    const merged = Mesh.MergeMeshes(group, true, true, undefined, false, false);
    if (!merged) throw new Error("Could not merge building LOD0 meshes.");
    const rootInverse = root.computeWorldMatrix(true).clone();
    rootInverse.invert();
    merged.bakeTransformIntoVertices(rootInverse);
    merged.parent = root;
    merged.name = `${lot ? "lot" : "mass"}_merged-${mergedMeshes.length}`;
    merged.useVertexColors = useVertexColors;
    merged.hasVertexAlpha = hasVertexAlpha;
    merged.isPickable = false;
    root.getScene().removeMesh(merged, true);
    sourceMeshes.push(...group);
    mergedMeshes.push(merged);
  }
  return { sourceMeshes, mergedMeshes };
}

function mergeLod1MeshGroup(
  root: TransformNode,
  meshes: readonly Mesh[],
  material: StandardMaterial,
  label: string,
): Mesh {
  const receiveShadows = meshes.some((mesh) => mesh.receiveShadows);
  for (const mesh of meshes) mesh.material = material;
  const merged =
    meshes.length === 1
      ? meshes[0]
      : Mesh.MergeMeshes([...meshes], true, true, undefined, false, false);
  if (!merged) {
    throw new Error(`Could not merge building LOD1 ${label} meshes.`);
  }
  if (meshes.length > 1) {
    const rootInverse = root.computeWorldMatrix(true).clone();
    rootInverse.invert();
    merged.bakeTransformIntoVertices(rootInverse);
    merged.parent = root;
  }
  merged.name = `LOD1-${label}`;
  merged.material = material;
  merged.isPickable = false;
  merged.receiveShadows = receiveShadows;
  merged.useVertexColors = label === "surfaces";
  if (label === "surfaces") merged.hasVertexAlpha = false;
  if (meshes.length > 1) root.getScene().removeMesh(merged, true);
  return merged;
}

function surfaceGrainForMesh(name: string): SurfaceGrainKind | undefined {
  const lot = /^lot_(.+)$/.exec(name);
  if (lot) return lotGrainKind(lot[1]);
  return /^mass_.+_roof$/.test(name) ? "roof" : undefined;
}

function usesFacadeAtlas(name: string): boolean {
  return name.includes("_walls") || name.includes("_plinth");
}

function lod1MaterialGroup(name: string): "facade" | "surfaces" | undefined {
  if (/_(walls|plinth)$/.test(name)) return "facade";
  if (/^lot_/.test(name) || /^mass_.+_(roof|details)$/.test(name)) {
    return "surfaces";
  }
}

/** Flat lot and roof meshes ship without UVs; project them at the world pixel density. */
function projectGrainUvs(mesh: AbstractMesh): void {
  if (!(mesh instanceof Mesh)) return;
  const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
  const normals = mesh.getVerticesData(VertexBuffer.NormalKind);
  if (!positions || !normals) return;
  mesh.setVerticesData(VertexBuffer.UVKind, treeFoliageUvs(positions, normals));
}

/**
 * One terrain tile per texture repeat in description pixels. The GLB stores
 * description x negated, so u flips it back to keep tiles aligned with terrain.
 */
function projectTerrainUvs(mesh: AbstractMesh): void {
  if (!(mesh instanceof Mesh)) return;
  const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
  if (!positions) return;
  const tileMeters =
    GAME_CONSTANTS.grid.texturePixelsPerTile *
    GAME_CONSTANTS.grid.metersPerPixel;
  const uvs = new Float32Array((positions.length / 3) * 2);
  for (let vertex = 0; vertex < positions.length / 3; vertex++) {
    uvs[vertex * 2] = -positions[vertex * 3] / tileMeters;
    uvs[vertex * 2 + 1] = positions[vertex * 3 + 2] / tileMeters;
  }
  mesh.setVerticesData(VertexBuffer.UVKind, uvs);
}

/** Lazily created templates shared by all lot props of a scene. */
export class LotPropTemplates {
  private tree?: Mesh;
  private effects?: PropEffects;
  private gameTime?: number;
  private readonly vehicles = new Map<string, Mesh>();
  private readonly models = new Map<string, Mesh>();
  private readonly propMaterials = new Map<
    "flat" | "foliage" | "grain",
    StandardMaterial
  >();

  /**
   * With `instanceLayerMask` placements are hardware instances of the shared
   * templates, so repeated trees, props and cars batch into one draw call.
   */
  constructor(
    private readonly scene: Scene,
    private readonly simplified = false,
    private readonly preview?: "day" | "night",
    private readonly instanceLayerMask?: number,
  ) {}

  createTree(name: string, parent: TransformNode | null): AbstractMesh {
    this.tree ??= createTreeTemplate(this.scene, this.simplified);
    const mesh = this.place(this.tree, name, parent);
    mesh.isVisible = true;
    return mesh;
  }

  private place(
    template: Mesh,
    name: string,
    parent: TransformNode | null,
    unique = false,
  ): AbstractMesh {
    const mask = this.instanceLayerMask;
    if (mask !== undefined && !unique && template.getTotalVertices() > 0) {
      // Instances take lights and shadow receiving from their source.
      template.layerMask |= mask;
      template.receiveShadows = true;
      const instance = template.createInstance(name);
      instance.parent = parent;
      return instance;
    }
    const mesh = template.clone(name, parent);
    mesh.setEnabled(true);
    return mesh;
  }

  createVehicle(
    name: string,
    model: string,
    parent: TransformNode | null,
    seed = 0,
  ): AbstractMesh {
    const index = vehicleShapeIndex(model);
    const { paint, cab } = vehiclePaint(index, seed);
    const key = `${model}:${paint.toHexString()}:${cab.toHexString()}`;
    let template = this.vehicles.get(key);
    if (!template) {
      template = createVehicleModel(this.scene, model, this.simplified, seed);
      this.vehicles.set(key, template);
    }
    return this.place(template, name, parent);
  }

  /** `unique` returns a separate mesh, for use as a thin-instance source. */
  createProp(
    name: string,
    asset: string,
    parent: TransformNode | null,
    unique = false,
  ): AbstractMesh {
    const mesh = this.place(this.propTemplate(asset), name, parent, unique);
    const effect = propCatalogEntry(asset)?.effect;
    if (!this.simplified && effect) {
      if (!this.effects) {
        this.effects = new PropEffects(this.scene, this.preview);
        if (this.gameTime !== undefined)
          this.effects.setNight(propNight(this.gameTime));
      }
      this.effects.attach(mesh, effect);
    }
    return mesh;
  }

  setGameTime(seconds: number): void {
    this.gameTime = seconds;
    this.effects?.setNight(propNight(seconds));
  }

  private propTemplate(asset: string): Mesh {
    let template = this.models.get(asset);
    if (!template) {
      const prop = propCatalogEntry(asset);
      if (!prop) throw new Error(`Unknown prop asset: ${asset}`);
      if (isEffectOnlyProp(prop)) {
        template = new Mesh(asset, this.scene);
        template.isPickable = false;
        template.setEnabled(false);
        this.models.set(asset, template);
        return template;
      }
      template = createPropModel(this.scene, prop, this.simplified ? 1 : 0);
      const kind = this.simplified
        ? "flat"
        : prop.category === "tree"
          ? "foliage"
          : isBlenderProp(prop)
            ? "grain"
            : "flat";
      let material = this.propMaterials.get(kind);
      if (!material) {
        material = new StandardMaterial(`catalog-props-${kind}`, this.scene);
        material.specularColor = Color3.Black();
        material.linkEmissiveWithDiffuse = true;
        material.emissiveColor = Color3.White().scale(
          GAME_CONSTANTS.building.lotAmbientFraction,
        );
        if (kind === "foliage")
          material.diffuseTexture = createTreeFoliageTexture(this.scene);
        if (kind === "grain")
          material.diffuseTexture = createSurfaceGrainTexture(
            this.scene,
            "asphalt",
          );
        this.propMaterials.set(kind, material);
      }
      template.material = material;
      this.models.set(asset, template);
    }
    return template;
  }

  dispose(): void {
    this.effects?.dispose();
    this.tree?.dispose(false, true);
    for (const template of this.vehicles.values())
      template.dispose(false, true);
    this.vehicles.clear();
    for (const model of this.models.values()) model.dispose();
    this.models.clear();
    for (const material of this.propMaterials.values())
      material.dispose(false, true);
    this.propMaterials.clear();
    this.tree = undefined;
  }
}

/** Places lot props; `toSpace` maps description pixels into the parent space. */
export function placeLotProps(
  templates: LotPropTemplates,
  props: Pick<BuildingMetadata, "trees" | "props"> & {
    vehicles?: (NonNullable<BuildingMetadata["vehicles"]>[number] & {
      paintSeed?: number;
    })[];
  },
  toSpace: (point: readonly [number, number, number]) => Vector3,
  headingAngle: (side: Side) => number,
  parent: TransformNode | null,
  prefix: string,
): AbstractMesh[] {
  const meshes: AbstractMesh[] = [];
  for (const [index, tree] of (props.trees ?? []).entries()) {
    const name = `${prefix}-tree-${index}`;
    const mesh = templates.createTree(name, parent);
    mesh.position.copyFrom(toSpace(tree.pos_px));
    meshes.push(mesh);
  }
  for (const [index, vehicle] of (props.vehicles ?? []).entries()) {
    const mesh = templates.createVehicle(
      `${prefix}-vehicle-${index}`,
      vehicle.model,
      parent,
      vehicle.paintSeed ?? index,
    );
    mesh.position.copyFrom(toSpace(vehicle.pos_px));
    mesh.rotation.y = headingAngle(vehicle.heading);
    meshes.push(mesh);
  }
  for (const prop of props.props ?? []) {
    const name = `${prefix}-prop-${prop.id}`;
    const mesh = templates.createProp(name, prop.asset, parent);
    mesh.position.copyFrom(toSpace(prop.pos_px));
    mesh.rotation.y = headingAngle(prop.heading);
    meshes.push(mesh);
  }
  return meshes;
}
