/** Shared loading of generated building assets: metadata, materials and lot props. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Material } from "@babylonjs/core/Materials/material.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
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
import { propCatalogEntry } from "../../../../assets/props/catalog.mts";
import { createTreeTemplate } from "../streaming/vegetation";
import { createPropModel } from "./prop-model";
import { createPropBillboard, setBillboardBounds } from "./prop-billboard";
import {
  createSurfaceGrainTexture,
  lotGrainKind,
  type SurfaceGrainKind,
} from "./surface-grain";
import { createTreeFoliageTexture, treeFoliageUvs } from "./tree-foliage";
import { createVehicleModel } from "./vehicle-renderer";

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

/** Owns the materials of one building asset and assigns them by GLB mesh name. */
export class BuildingMaterials {
  private readonly textures: Texture[];
  private readonly facade: StandardMaterial;
  private readonly detail: StandardMaterial;
  private readonly named = new Map<string, StandardMaterial>();
  private readonly grains = new Map<SurfaceGrainKind, Texture>();
  /** Resolves when both textures have loaded; rejects when one fails. */
  readonly ready: Promise<void>;

  constructor(
    private readonly scene: Scene,
    assetDirectory: string,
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
    this.ready = Promise.all(loads).then(() => undefined);
    this.textures = [albedo, emissive];
    this.facade = new StandardMaterial(`${prefix}-facade-material`, scene);
    this.facade.diffuseTexture = albedo;
    this.facade.emissiveTexture = emissive;
    const intensity = GAME_CONSTANTS.debug.buildingPreviewEmissiveIntensity;
    this.facade.emissiveColor = new Color3(intensity, intensity, intensity);
    // Alpha test keeps parapet cut-outs crisp and avoids the blended pass.
    this.facade.transparencyMode = Material.MATERIAL_ALPHATEST;
    this.facade.useAlphaFromDiffuseTexture = true;
    this.detail = new StandardMaterial(`${prefix}-detail-material`, scene);
    this.detail.diffuseColor = colorFromRgb(metadata.detailColor);
  }

  assign(mesh: AbstractMesh, inWorld = false): void {
    if (mesh.name.includes("_walls") || mesh.name.includes("_plinth")) {
      mesh.material = this.facade;
      return;
    }
    if (mesh.name === "lot_marking") {
      mesh.material = this.flat(
        mesh.name,
        this.metadata.markingColor ?? [0, 0, 0],
        true,
        inWorld,
      );
      return;
    }
    const lotMatch = /^lot_(.+)$/.exec(mesh.name);
    if (lotMatch) {
      mesh.material = this.flat(
        mesh.name,
        this.metadata.lotColors?.[lotMatch[1]] ?? this.metadata.detailColor,
        true,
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
        false,
        "roof",
      );
      projectGrainUvs(mesh);
      return;
    }
    mesh.material = this.detail;
  }

  dispose(): void {
    for (const material of this.named.values()) material.dispose();
    this.facade.dispose();
    this.detail.dispose();
    for (const texture of this.textures) texture.dispose();
    for (const texture of this.grains.values()) texture.dispose();
  }

  private flat(
    name: string,
    color: Rgb,
    matte = true,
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
      if (matte) material.specularColor = Color3.Black();
      this.named.set(name, material);
    }
    return material;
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

/** Lazily created templates shared by all lot props of a scene. */
export class LotPropTemplates {
  private tree?: Mesh;
  private readonly billboards = new Map<string, Mesh>();
  private readonly vehicles = new Map<string, Mesh>();
  private readonly models = new Map<string, Mesh>();
  private readonly propMaterials = new Map<
    "flat" | "foliage",
    StandardMaterial
  >();

  constructor(
    private readonly scene: Scene,
    private readonly simplified = false,
  ) {}

  createTree(name: string, parent: TransformNode | null): Mesh {
    this.tree ??= createTreeTemplate(this.scene, this.simplified);
    const mesh = this.tree.clone(name, parent);
    mesh.setEnabled(true);
    mesh.isVisible = true;
    return mesh;
  }

  createVehicle(
    name: string,
    model: string,
    parent: TransformNode | null,
  ): Mesh {
    let template = this.vehicles.get(model);
    if (!template) {
      template = createVehicleModel(this.scene, model, this.simplified);
      this.vehicles.set(model, template);
    }
    const mesh = template.clone(name, parent);
    mesh.setEnabled(true);
    return mesh;
  }

  createTreeBillboard(name: string, parent: TransformNode | null): Mesh {
    this.tree ??= createTreeTemplate(this.scene, this.simplified);
    return this.cloneBillboard("legacy-tree", this.tree, name, parent);
  }

  createPropBillboard(
    name: string,
    asset: string,
    parent: TransformNode | null,
  ): Mesh {
    return this.cloneBillboard(asset, this.propTemplate(asset), name, parent);
  }

  private cloneBillboard(
    key: string,
    source: Mesh,
    name: string,
    parent: TransformNode | null,
  ): Mesh {
    let template = this.billboards.get(key);
    if (!template) {
      template = createPropBillboard(source);
      this.billboards.set(key, template);
    }
    const mesh = template.clone(name, parent);
    setBillboardBounds(mesh, template);
    mesh.setEnabled(true);
    return mesh;
  }

  createProp(name: string, asset: string, parent: TransformNode | null): Mesh {
    const mesh = this.propTemplate(asset).clone(name, parent);
    mesh.setEnabled(true);
    return mesh;
  }

  private propTemplate(asset: string): Mesh {
    let template = this.models.get(asset);
    if (!template) {
      const prop = propCatalogEntry(asset);
      if (!prop) throw new Error(`Unknown prop asset: ${asset}`);
      template = createPropModel(this.scene, prop, this.simplified ? 1 : 0);
      const kind =
        !this.simplified && prop.category === "tree" ? "foliage" : "flat";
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
        this.propMaterials.set(kind, material);
      }
      template.material = material;
      this.models.set(asset, template);
    }
    return template;
  }

  dispose(): void {
    for (const model of this.billboards.values()) model.dispose(false, true);
    this.billboards.clear();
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
  props: Pick<BuildingMetadata, "trees" | "vehicles" | "props">,
  toSpace: (point: readonly [number, number, number]) => Vector3,
  headingAngle: (side: Side) => number,
  parent: TransformNode | null,
  prefix: string,
  billboard = false,
): Mesh[] {
  const meshes: Mesh[] = [];
  for (const [index, tree] of (props.trees ?? []).entries()) {
    const name = `${prefix}-tree-${index}`;
    const mesh = billboard
      ? templates.createTreeBillboard(name, parent)
      : templates.createTree(name, parent);
    mesh.position.copyFrom(toSpace(tree.pos_px));
    meshes.push(mesh);
  }
  for (const [index, vehicle] of (props.vehicles ?? []).entries()) {
    const mesh = templates.createVehicle(
      `${prefix}-vehicle-${index}`,
      vehicle.model,
      parent,
    );
    mesh.position.copyFrom(toSpace(vehicle.pos_px));
    mesh.rotation.y = headingAngle(vehicle.heading);
    meshes.push(mesh);
  }
  for (const prop of props.props ?? []) {
    const name = `${prefix}-prop-${prop.id}`;
    const mesh = billboard
      ? templates.createPropBillboard(name, prop.asset, parent)
      : templates.createProp(name, prop.asset, parent);
    mesh.position.copyFrom(toSpace(prop.pos_px));
    mesh.rotation.y = headingAngle(prop.heading);
    meshes.push(mesh);
  }
  return meshes;
}
