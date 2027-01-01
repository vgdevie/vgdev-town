/** Renders placed buildings from streamed chunks with their lot props and parked vehicles. */
// spec: 16#отображение
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Material } from "@babylonjs/core/Materials/material.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { AssetContainer } from "@babylonjs/core/assetContainer.js";
import {
  Matrix,
  Quaternion,
  Vector3,
} from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { CreateLineSystem } from "@babylonjs/core/Meshes/Builders/linesBuilder.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { Ray } from "@babylonjs/core/Culling/ray.core.js";
import "@babylonjs/core/Culling/ray.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
import "@babylonjs/core/Rendering/outlineRenderer.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { fillParking, parkingSeed } from "@vgdev/building-gen/lot";
import {
  isBlenderProp,
  propCatalogEntry,
} from "../../../../assets/props/catalog.mts";
import {
  BuildingMaterials,
  LotPropTemplates,
  loadBuildingMetadata,
  mergeLod0Meshes,
  sideDirections,
  type BuildingMetadata,
} from "./building-assets";
import {
  createVehicleRect,
  VEHICLE_SHAPES,
  vehiclePaint,
  vehicleRectColorToRef,
  vehicleShapeIndex,
} from "./vehicle-models";
import { buildingCatalogEntry } from "./building-catalog";
import { BuildingLodDither, buildingLodBlend } from "./building-lod-dither";
import {
  buildingFootprint,
  ConstructionKit,
  ConstructionSite,
  type BuildingFootprint,
} from "./building-construction";
import { attachInfoData, infoDataStore } from "./info-layers/data-store";
import { prewarmForInfoWhite, setInfoRole } from "./info-white";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import {
  decorationCullBand,
  decorationLod,
  decorationSizeBand,
  type DecorationLod,
} from "./decoration-lod";
import {
  LEGACY_TREE_BILLBOARD,
  type NatureBillboardInstance,
} from "./nature-billboards";
import type { PlacedBuildingInstance } from "../streaming/chunk-buildings";
import { buildingIdentity } from "../streaming/streamed-buildings";
import type { ShadowCasters } from "./terrain-shadows";
import { Plane } from "@babylonjs/core/Maths/math.plane.js";

// Outside Babylon's default mesh mask, so existing terrain/road lighting is unchanged.
const buildingLightMask = 0x10000000;

interface LoadedBuilding {
  container: AssetContainer;
  materials: BuildingMaterials;
  metadata: BuildingMetadata;
  lod1Meshes: readonly Mesh[];
  lod2Mesh: Mesh | undefined;
  transitionMaterials: readonly StandardMaterial[];
  /** LOD0 meshes of the body, without the lot. */
  bodyMeshes: readonly Mesh[];
  footprint?: BuildingFootprint;
}

export interface BuildingGhost {
  readonly meshes: ReadonlySet<AbstractMesh>;
  setPosition(instance: PlacedBuildingInstance): void;
  setValid(valid: boolean | undefined): void;
  dispose(): void;
}

interface PlacedNode {
  anchor: TransformNode;
  instance: PlacedBuildingInstance;
  levels: readonly [TransformNode, TransformNode];
  casters: readonly [AbstractMesh[], AbstractMesh[]];
  casterLod?: 0 | 1 | 2;
  props: readonly [TransformNode, TransformNode];
  propMeshes: readonly AbstractMesh[][];
  propSizeBands: readonly number[];
  simplePropSizeBands: readonly number[];
  vehicles: TransformNode;
  lotVehicles: readonly LotVehiclePlacement[];
  construction?: Construction;
}

interface Construction {
  site: ConstructionSite;
  start: number;
  height: number;
  baseY: number;
  /** Shared by every material of the body; lowering `d` raises the cut. */
  cut: Plane;
  materials: readonly StandardMaterial[];
  finished: boolean;
  rebuilding: boolean;
}

/** Private copy of a building material that can be clipped without touching other buildings. */
function clippedMaterial(
  source: StandardMaterial,
  scene: Scene,
  cut: Plane,
): StandardMaterial {
  const material = new StandardMaterial(`${source.name}-construction`, scene);
  material.diffuseTexture = source.diffuseTexture;
  material.emissiveTexture = source.emissiveTexture;
  material.diffuseColor.copyFrom(source.diffuseColor);
  material.emissiveColor.copyFrom(source.emissiveColor);
  material.specularColor.copyFrom(source.specularColor);
  material.ambientColor.copyFrom(source.ambientColor);
  material.transparencyMode = source.transparencyMode;
  material.useAlphaFromDiffuseTexture = source.useAlphaFromDiffuseTexture;
  material.useEmissiveAsIllumination = source.useEmissiveAsIllumination;
  material.linkEmissiveWithDiffuse = source.linkEmissiveWithDiffuse;
  material.disableLighting = source.disableLighting;
  material.backFaceCulling = source.backFaceCulling;
  material.metadata = source.metadata;
  material.clipPlane = cut;
  return material;
}

interface LotVehiclePlacement {
  instance: PlacedBuildingInstance;
  model: string;
  paintSeed: number;
  position: Vector3;
  rotationY: number;
  parkingIndex: number;
}

interface LotVehicleInstanceGroup {
  mesh: Mesh;
  placements: readonly LotVehiclePlacement[];
  matrices: Float32Array;
}

interface ChunkLotVehicleBatch {
  root: TransformNode;
  group: LotVehicleInstanceGroup;
}

interface PropGroup {
  matrices: Matrix[];
  sizeBand: number;
  /** Reuse the first detailed mesh for repeated props without individual effects. */
  near?: { mesh: AbstractMesh; meshes: AbstractMesh[]; bands: number[] };
}

interface ChunkPropBatch {
  root: TransformNode;
  groups: { mesh: Mesh; sizeBand: number; lod: 0 | 1 }[];
  x: number;
  z: number;
}

interface PreparedLod2 {
  data: VertexData;
  sideOrientation: number;
  baseY: number;
  spot: BuildingSpot;
}

interface ChunkLod2Batch {
  root: TransformNode;
  mesh: Mesh;
  x: number;
  z: number;
}

function isBatchedProp(asset: string): boolean {
  const prop = propCatalogEntry(asset);
  return prop !== undefined && isBlenderProp(prop);
}

export function buildingLod(
  viewHeight: number,
  current: 0 | 1,
  lodViewHeightMeters: number = GAME_CONSTANTS.building.lodViewHeightMeters,
): 0 | 1 {
  const { lodHysteresisFraction } = GAME_CONSTANTS.building;
  const threshold =
    lodViewHeightMeters * (current === 1 ? 1 - lodHysteresisFraction : 1);
  return viewHeight >= threshold ? 1 : 0;
}

export function buildingThreeLod(
  viewHeight: number,
  current: 0 | 1 | 2,
  lodViewHeightMeters: number = GAME_CONSTANTS.building.lodViewHeightMeters,
  lod2ViewHeightMeters: number = GAME_CONSTANTS.building.lod2ViewHeightMeters,
): 0 | 1 | 2 {
  const { lodHysteresisFraction } = GAME_CONSTANTS.building;
  if (
    current === 2 &&
    viewHeight < lod2ViewHeightMeters * (1 - lodHysteresisFraction)
  ) {
    return viewHeight >= lodViewHeightMeters * (1 - lodHysteresisFraction)
      ? 1
      : 0;
  }
  if (
    current === 1 &&
    viewHeight < lodViewHeightMeters * (1 - lodHysteresisFraction)
  ) {
    return 0;
  }
  if (viewHeight >= lod2ViewHeightMeters) return 2;
  if (viewHeight >= lodViewHeightMeters) return 1;
  return 0;
}

// MSFT_lod progressively replaces meshes after loading; expose all roots for explicit LOD control.
function exposeLods({ json }: { json: object }): void {
  const gltf = json as {
    scene: number;
    scenes: { nodes: number[] }[];
    nodes: { name?: string }[];
  };
  gltf.scenes[gltf.scene].nodes = ["LOD0", "LOD1", "LOD2"].map((name) => {
    const index = gltf.nodes.findIndex((node) => node.name === name);
    if (index < 0) throw new Error(`Building GLB is missing ${name}`);
    return index;
  });
}

function excludeBatchedLod(entity: unknown): boolean {
  return !(entity instanceof TransformNode && entity.name === "LOD2");
}

export function mergeLod2Template(meshes: Mesh[]): Mesh | null {
  for (const mesh of meshes) mesh.makeGeometryUnique();
  const reflectedSingle =
    meshes.length === 1 && meshes[0].computeWorldMatrix(true).determinant() < 0;
  const merged = Mesh.MergeMeshes(meshes, true, true);
  // Babylon's single-mesh merge bakes reflection without reversing indices.
  if (merged && reflectedSingle) merged.flipFaces();
  return merged;
}

/**
 * Height above the base, 0…1 over the fade, and the slot of the building in the
 * value texture of information layers, packed in the unused vertex alpha as
 * `slot + fade / 2`.
 */
function encodeBaseFade(data: VertexData, baseY: number, slot: number): void {
  const { positions, colors } = data;
  if (!positions || !colors) return;
  // ExtractFromMesh expands RGB to RGBA. This CPU copy belongs to the batch.
  for (let vertex = 0; vertex < positions.length / 3; vertex++) {
    const height = positions[vertex * 3 + 1] - baseY;
    colors[vertex * 4 + 3] =
      slot +
      Math.min(
        1,
        Math.max(0, height / GAME_CONSTANTS.infoLayers.baseFadeMeters),
      ) /
        2;
  }
}

/** A drawn building: its origin tile key, global centre and roof height in metres. */
export interface BuildingSpot {
  /** `originX,originZ`. */
  origin: string;
  x: number;
  z: number;
  roofY: number;
}

/** Anchor transform of a placed building: footprint centre at the base height. */
export function buildingAnchor(
  instance: PlacedBuildingInstance,
  originX: number,
  originZ: number,
): { x: number; y: number; z: number; rotationY: number } {
  const tile = GAME_CONSTANTS.grid.metersPerTile;
  const odd = instance.rotation % 2 === 1;
  const width = odd ? instance.depth : instance.width;
  const depth = odd ? instance.width : instance.depth;
  return {
    x: (instance.originX + width / 2) * tile - originX,
    y: instance.baseHeight * GAME_CONSTANTS.terrain.heightStepMeters,
    z: (instance.originZ + depth / 2) * tile - originZ,
    // Babylon's left-handed +Y rotation turns clockwise seen from above (s → w).
    rotationY: (instance.rotation * Math.PI) / 2,
  };
}

/** Box around the walls of a building; lot props and vehicles stay outside. */
function modelBounds(
  node: PlacedNode,
): { min: Vector3; max: Vector3 } | undefined {
  let min: Vector3 | undefined;
  let max: Vector3 | undefined;
  for (const mesh of node.casters[0]) {
    mesh.computeWorldMatrix(true);
    const box = mesh.getBoundingInfo().boundingBox;
    min = min ? Vector3.Minimize(min, box.minimumWorld) : box.minimumWorld;
    max = max ? Vector3.Maximize(max, box.maximumWorld) : box.maximumWorld;
  }
  return min && max ? { min: min.clone(), max: max.clone() } : undefined;
}

/** Base frame, corner posts and top frame around a footprint, as one mesh. */
function createOutline(
  scene: Scene,
  instance: PlacedBuildingInstance,
  height: number,
): Mesh {
  const { outlineThicknessMeters: line, outlineMarginMeters: margin } =
    GAME_CONSTANTS.buildingCard;
  const tile = GAME_CONSTANTS.grid.metersPerTile;
  const odd = instance.rotation % 2 === 1;
  const halfX = ((odd ? instance.depth : instance.width) * tile) / 2 + margin;
  const halfZ = ((odd ? instance.width : instance.depth) * tile) / 2 + margin;
  const bars: Mesh[] = [];
  const bar = (
    width: number,
    tall: number,
    depth: number,
    x: number,
    y: number,
    z: number,
  ) => {
    const box = CreateBox(
      "building-outline",
      { width, height: tall, depth },
      scene,
    );
    box.position.set(x, y, z);
    bars.push(box);
  };
  for (const y of [line / 2, height]) {
    for (const side of [-1, 1]) {
      bar(2 * halfX + line, line, line, 0, y, side * halfZ);
      bar(line, line, 2 * halfZ + line, side * halfX, y, 0);
    }
  }
  for (const x of [-halfX, halfX]) {
    for (const z of [-halfZ, halfZ]) bar(line, height, line, x, height / 2, z);
  }
  const mesh = Mesh.MergeMeshes(bars, true, true)!;
  mesh.name = "building-outline";
  mesh.isPickable = false;
  return mesh;
}

/** Unlit accent, kept colored in the white world of information layers. */
function outlineMaterial(scene: Scene): StandardMaterial {
  const material = new StandardMaterial("building-outline-material", scene);
  material.disableLighting = true;
  material.emissiveColor = Color3.FromHexString("#f5a74c");
  setInfoRole(material, "overlay");
  return material;
}

export class BuildingLayer {
  private catchment?: Mesh;
  private catchmentOrigin = [0, 0];
  private outlined?: { mesh: Mesh; instance: PlacedBuildingInstance };
  private outlineMaterial?: StandardMaterial;
  private readonly assets = new Map<string, Promise<LoadedBuilding>>();
  private readonly chunks = new Map<string, PlacedNode[]>();
  /** Drawn buildings by chunk, for the columns of information layers. */
  readonly spots = new Map<string, readonly BuildingSpot[]>();
  /** Grows with every change of `spots`. */
  spotsVersion = 0;
  private readonly claimed = new Map<string, readonly string[]>();
  private readonly lotVehicleBatches = new Map<string, ChunkLotVehicleBatch>();
  private lotVehicleMaterial?: StandardMaterial;
  private readonly propBatches = new Map<string, ChunkPropBatch>();
  private readonly lod2Batches = new Map<string, ChunkLod2Batch>();
  private readonly lod2Material: StandardMaterial;
  private readonly loading = new Map<string, symbol>();
  private readonly ready = new Map<string, Generator<void, void>>();
  private readonly cancelDrawCheck = new Map<string, () => void>();
  private completed = 0;
  private discarded = 0;
  private applyMs = 0;
  private applyMaxMs = 0;
  private readonly templates: LotPropTemplates;
  private readonly simpleTemplates: LotPropTemplates;
  private readonly fill: HemisphericLight;
  private lod: 0 | 1 | 2 = 0;
  private readonly lodBlend = { fraction: 0 };
  private propLod: DecorationLod = 0;
  private propCullBand = 0;
  private vehicleLod: 0 | 1 = 0;
  private originX = 0;
  private originZ = 0;
  private disposed = false;
  private infoWhite = false;
  /** Start time of every building being constructed, by identity. */
  private readonly builds = new Map<string, number>();
  private readonly constructing = new Set<PlacedNode>();
  /** Latest instances of each chunk, to rebuild it after a construction. */
  private readonly requested = new Map<
    string,
    readonly PlacedBuildingInstance[]
  >();
  private kit?: ConstructionKit;
  private clock: () => number = () => performance.now();

  constructor(
    private readonly scene: Scene,
    private readonly worldSeed: number,
    private readonly onError: (error: Error) => void,
    private readonly setLotBillboards: (
      key: string,
      billboards: readonly NatureBillboardInstance[],
    ) => void,
    private readonly onRenderedCount: (count: number) => void = () => {},
    private readonly shadows?: ShadowCasters,
    private readonly attachFog?: (material: StandardMaterial) => void,
  ) {
    this.fill = new HemisphericLight("building-fill", Vector3.Up(), scene);
    this.fill.includeOnlyWithLayerMask = buildingLightMask;
    this.fill.intensity = GAME_CONSTANTS.building.fillLightIntensity;
    this.fill.groundColor.setAll(1);
    this.fill.specular.setAll(0);
    this.templates = new LotPropTemplates(
      scene,
      false,
      undefined,
      buildingLightMask,
    );
    this.simpleTemplates = new LotPropTemplates(
      scene,
      true,
      undefined,
      buildingLightMask,
    );
    this.lod2Material = new StandardMaterial("building-lod2-material", scene);
    this.lod2Material.specularColor.setAll(0);
    setInfoRole(this.lod2Material, "building");
    attachInfoData(this.lod2Material, { kind: "buildings" });
    this.attachFog?.(this.lod2Material);
  }

  setGameTime(seconds: number): void {
    this.templates.setGameTime(seconds);
  }

  /** Replaces the wall clock of construction animations, for deterministic scenes. */
  setConstructionClock(clock: () => number): void {
    this.clock = clock;
  }

  /** Buildings that just appeared: animate them when they are drawn. */
  construct(instances: readonly PlacedBuildingInstance[]): void {
    if (this.disposed || this.infoWhite) return;
    const now = this.clock();
    for (const instance of instances) {
      this.builds.set(buildingIdentity(instance), now);
    }
  }

  /** Buildings that were demolished or unloaded. */
  forget(instances: readonly PlacedBuildingInstance[]): void {
    for (const instance of instances) {
      this.builds.delete(buildingIdentity(instance));
    }
  }

  /** Buildings still being constructed, for diagnostics and scenes. */
  get constructions(): number {
    return this.builds.size;
  }

  /**
   * White world of information layers: only LOD2 chunk batches at any zoom,
   * without lot props or parked vehicles. The batches then cast the shadows.
   */
  setInfoWhite(enabled: boolean): void {
    if (enabled === this.infoWhite) return;
    this.infoWhite = enabled;
    for (const batch of this.lod2Batches.values()) this.castLod2(batch);
    this.refresh();
    if (enabled && this.builds.size) {
      // The white world shows data, so pending constructions finish at once.
      const keys = [...this.requested].filter(([, instances]) =>
        instances.some((instance) =>
          this.builds.has(buildingIdentity(instance)),
        ),
      );
      this.builds.clear();
      for (const [key, instances] of keys) this.rebuild(key, instances);
    }
  }

  private get shownLod(): 0 | 1 | 2 {
    return this.infoWhite ? 2 : this.lod;
  }

  private castLod2({ mesh }: ChunkLod2Batch): void {
    if (!this.infoWhite) {
      this.shadows?.remove(mesh);
      return;
    }
    this.shadows?.add(mesh);
    // Receiving would need another shader variant; the boxes only cast.
    mesh.receiveShadows = false;
  }

  private refresh(): void {
    const lod = this.shownLod;
    for (const [key, batch] of this.lod2Batches) {
      batch.root.setEnabled(lod === 2 || !this.chunks.has(key));
    }
    for (const batch of this.lotVehicleBatches.values()) {
      batch.root.setEnabled(this.vehicleLod === 1 && lod !== 2);
    }
    for (const nodes of this.chunks.values()) {
      for (const node of nodes) this.updateLod(node);
    }
    for (const batch of this.propBatches.values()) this.updatePropBatch(batch);
  }

  setViewHeight(
    height: number,
    viewportHeight: number,
    buildingThreshold: number = GAME_CONSTANTS.building.lodViewHeightMeters,
    propThreshold: number = GAME_CONSTANTS.vegetation.lodViewHeightMeters,
    vehicleThreshold: number = GAME_CONSTANTS.traffic.vehicleRender
      .rectLodViewHeightMeters,
    lod2Threshold: number = GAME_CONSTANTS.building.lod2ViewHeightMeters,
  ): void {
    if (
      !Number.isFinite(height) ||
      height <= 0 ||
      !Number.isFinite(viewportHeight) ||
      viewportHeight <= 0 ||
      !Number.isFinite(buildingThreshold) ||
      buildingThreshold <= 0 ||
      !Number.isFinite(propThreshold) ||
      propThreshold <= 0 ||
      !Number.isFinite(vehicleThreshold) ||
      vehicleThreshold <= 0 ||
      !Number.isFinite(lod2Threshold) ||
      lod2Threshold <= 0
    ) {
      throw new RangeError(
        "Building LOD view heights must be finite and positive.",
      );
    }
    const lod = buildingThreeLod(
      height,
      this.lod,
      buildingThreshold,
      lod2Threshold,
    );
    const previousBlend = this.lodBlend.fraction;
    this.lodBlend.fraction = buildingLodBlend(height, buildingThreshold);
    const propLod = decorationLod(height, this.propLod, propThreshold);
    const propCullBand = decorationCullBand(
      height,
      viewportHeight,
      this.propCullBand,
    );
    const vehicleLod = buildingLod(height, this.vehicleLod, vehicleThreshold);
    if (
      lod === this.lod &&
      (previousBlend === 0) === (this.lodBlend.fraction === 0) &&
      (previousBlend === 1) === (this.lodBlend.fraction === 1) &&
      propLod === this.propLod &&
      propCullBand === this.propCullBand &&
      vehicleLod === this.vehicleLod
    )
      return;
    this.lod = lod;
    this.propLod = propLod;
    this.propCullBand = propCullBand;
    this.vehicleLod = vehicleLod;
    this.refresh();
  }

  /** Placed buildings and active LOD levels, for performance diagnostics. */
  get diagnostics(): {
    buildings: number;
    buildingLod: 0 | 1 | 2;
    propLod: DecorationLod;
    propCullBand: number;
    lotVehicleLod: 0 | 1;
  } {
    let buildings = 0;
    for (const nodes of this.chunks.values()) buildings += nodes.length;
    return {
      buildings,
      buildingLod: this.lod,
      propLod: this.propLod,
      propCullBand: this.propCullBand,
      lotVehicleLod: this.vehicleLod,
    };
  }

  get pending(): number {
    return this.loading.size + this.ready.size;
  }

  /** Chunk counts and main-thread work since the previous Rec sample. */
  takeDiagnostics() {
    const result = {
      pending: this.pending,
      completed: this.completed,
      discarded: this.discarded,
      applyMs: this.applyMs,
      applyMaxMs: this.applyMaxMs,
    };
    this.completed = this.discarded = this.applyMs = this.applyMaxMs = 0;
    return result;
  }

  /** A Babylon operation cannot be interrupted; check the budget between steps. */
  update(budgetMs: number): void {
    this.animateConstructions();
    if (!this.ready.size || !(budgetMs > 0)) return;
    const start = performance.now();
    let elapsed = 0;
    for (const [key, work] of this.ready) {
      try {
        do {
          const { done } = work.next();
          elapsed = performance.now() - start;
          if (done) {
            this.ready.delete(key);
            this.completed++;
            break;
          }
        } while (elapsed < budgetMs);
      } catch (error) {
        this.ready.delete(key);
        this.onError(error instanceof Error ? error : new Error(String(error)));
        elapsed = performance.now() - start;
      }
      if (elapsed >= budgetMs) break;
    }
    this.applyMs += elapsed;
    this.applyMaxMs = Math.max(this.applyMaxMs, elapsed);
  }

  private cancel(key: string): void {
    const work = this.ready.get(key);
    if (this.loading.delete(key) || this.ready.delete(key)) this.discarded++;
    work?.return();
  }

  private animateConstructions(): void {
    if (!this.constructing.size) return;
    const now = this.clock();
    const done: PlacedNode[] = [];
    for (const node of this.constructing) {
      if (this.animate(node, now)) done.push(node);
    }
    const keys = new Set<string>();
    for (const node of done) {
      for (const [key, nodes] of this.chunks) {
        if (nodes.includes(node)) keys.add(key);
      }
    }
    for (const key of keys) {
      const instances = this.requested.get(key);
      if (instances) this.rebuild(key, instances);
    }
  }

  private rebuild(
    key: string,
    instances: readonly PlacedBuildingInstance[],
  ): void {
    const [cx, cz] = key.split(",").map(Number);
    this.setChunk(cx, cz, instances);
  }

  /** Moves the cut to the current height; true once the lot may be landscaped. */
  private animate(node: PlacedNode, now: number): boolean {
    const construction = node.construction!;
    const { durationMs, landscapingDelayMs } =
      GAME_CONSTANTS.buildingConstruction;
    const elapsed = now - construction.start;
    const height =
      Math.min(1, Math.max(0, elapsed / durationMs)) * construction.height;
    construction.cut.d = -(construction.baseY + height);
    if (!construction.finished) {
      construction.site.update(height, now);
      if (elapsed >= durationMs) {
        construction.finished = true;
        // The cut stays just above the roof until the chunk is rebuilt.
        construction.cut.d = -(construction.baseY + construction.height + 1);
        this.setSiteCasters(node, false);
        construction.site.root.setEnabled(false);
      }
    } else {
      construction.cut.d = -(construction.baseY + construction.height + 1);
    }
    if (construction.rebuilding || elapsed < durationMs + landscapingDelayMs)
      return false;
    construction.rebuilding = true;
    this.builds.delete(buildingIdentity(node.instance));
    return true;
  }

  private setSiteCasters(node: PlacedNode, cast: boolean): void {
    const slab = node.construction!.site.slab;
    for (const casters of node.casters) {
      const index = casters.indexOf(slab);
      if (cast && index < 0) casters.push(slab);
      else if (!cast && index >= 0) casters.splice(index, 1);
    }
    if (!cast) this.shadows?.remove(slab);
  }

  /** The construction of an instance still running, if the model has a body. */
  private activeBuild(
    instance: PlacedBuildingInstance,
    loaded: LoadedBuilding,
  ): { start: number; footprint: BuildingFootprint } | undefined {
    const id = buildingIdentity(instance);
    const start = this.builds.get(id);
    if (start === undefined) return;
    const { durationMs, landscapingDelayMs } =
      GAME_CONSTANTS.buildingConstruction;
    const tile = GAME_CONSTANTS.grid.metersPerTile;
    if (this.clock() - start < durationMs + landscapingDelayMs) {
      loaded.footprint ??= buildingFootprint(
        loaded.bodyMeshes,
        instance.width * tile,
        instance.depth * tile,
      );
      if (loaded.footprint.height > 0)
        return { start, footprint: loaded.footprint };
    }
    this.builds.delete(id);
    return;
  }

  /** Replaces the buildings whose origin lies in chunk `(cx, cz)`. */
  setChunk(
    cx: number,
    cz: number,
    instances: readonly PlacedBuildingInstance[],
  ): void {
    if (this.disposed) return;
    const key = `${cx},${cz}`;
    this.cancel(key);
    const known = instances.filter((instance) =>
      buildingCatalogEntry(instance.assetId),
    );
    this.requested.set(key, instances);
    if (known.length === 0) {
      this.removeNodes(key);
      this.setLotBillboards(key, []);
      return;
    }
    if (!this.chunks.has(key)) this.removeLod2Batch(key);
    const token = Symbol();
    this.loading.set(key, token);
    void Promise.all(known.map((instance) => this.load(instance.assetId)))
      .then((loaded) => {
        if (this.loading.get(key) !== token) return;
        const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
        // Cached templates resolve before the next frame. Publish current placements
        // without waiting for detailed models of other chunks in the work queue.
        if (!this.chunks.has(key) && loaded.every((asset) => asset.lod2Mesh)) {
          const started = performance.now();
          const work = this.prepareLod2(
            cx * size,
            cz * size,
            known.map((instance) => ({ instance })),
            loaded,
          );
          let step = work.next();
          while (!step.done) step = work.next();
          this.buildLod2Batch(key, cx * size, cz * size, step.value);
          this.lod2Batches.get(key)?.root.setEnabled(true);
          const elapsed = performance.now() - started;
          this.applyMs += elapsed;
          this.applyMaxMs = Math.max(this.applyMaxMs, elapsed);
        }
        this.loading.delete(key);
        this.ready.set(
          key,
          this.buildChunk(key, cx * size, cz * size, known, loaded),
        );
      })
      .catch((error: unknown) => {
        if (this.loading.get(key) !== token) return;
        this.loading.delete(key);
        if (!this.chunks.has(key)) this.removeLod2Batch(key);
        this.onError(error instanceof Error ? error : new Error(String(error)));
      });
  }

  private *buildChunk(
    key: string,
    x: number,
    z: number,
    instances: readonly PlacedBuildingInstance[],
    loaded: readonly LoadedBuilding[],
  ): Generator<void, void> {
    // The old chunk stays visible (and pickable) until the replacement is complete.
    // Returning the iterator on eviction disposes every unpublished child.
    const stage = new TransformNode(`building-stage-${key}`, this.scene);
    stage.setEnabled(false);
    const nodes: PlacedNode[] = [];
    const billboards: NatureBillboardInstance[] = [];
    const groups = new Map<string, PropGroup>();
    let published = false;
    try {
      for (const [i, instance] of instances.entries()) {
        const anchor = buildingAnchor(instance, x, z);
        const transform = Matrix.RotationY(anchor.rotationY);
        transform.setTranslationFromFloats(anchor.x, anchor.y, anchor.z);
        nodes.push(
          yield* this.place(
            instance,
            loaded[i],
            stage,
            transform,
            groups,
            billboards,
          ),
        );
        yield;
      }
      const props = yield* this.buildPropBatch(key, x, z, stage, groups);
      const placements = nodes.flatMap((node) => node.lotVehicles);
      const vehicles = this.createLotVehicleBatch(key, placements, stage);
      const vehicleOriginX = this.originX;
      const vehicleOriginZ = this.originZ;
      if (vehicles) yield;
      const preview = !this.chunks.has(key) && this.lod2Batches.get(key);
      const lod2 = preview
        ? undefined
        : yield* this.prepareLod2(x, z, nodes, loaded);

      // Publish atomically, using the current camera state rather than the one
      // at the time the chunk was requested.
      if (!preview) this.removeNodes(key);
      this.chunks.set(key, nodes);
      published = true;
      try {
        if (lod2) this.buildLod2Batch(key, x, z, lod2);
        else if (preview) preview.root.setEnabled(this.shownLod === 2);
        if (props) {
          this.propBatches.set(key, props);
          props.root.parent = null;
          props.root.position.set(x - this.originX, 0, z - this.originZ);
          this.updatePropBatch(props);
        }
        if (vehicles) {
          this.lotVehicleBatches.set(key, vehicles);
          vehicles.root.parent = null;
          if (
            vehicleOriginX !== this.originX ||
            vehicleOriginZ !== this.originZ
          ) {
            this.updateLotVehicleMatrices(vehicles.group);
          }
          vehicles.root.setEnabled(
            this.vehicleLod === 1 && this.shownLod !== 2,
          );
        }
        for (const node of nodes) {
          node.anchor.parent = null;
          this.position(node);
          if (node.construction) {
            node.construction.site.root.parent = null;
            this.constructing.add(node);
            this.animate(node, this.clock());
          }
          this.updateLod(node);
        }
        this.setLotBillboards(key, billboards);
        this.reportWhenDrawn(key, nodes);
      } catch (error) {
        this.removeNodes(key);
        this.setLotBillboards(key, []);
        throw error;
      }
    } finally {
      if (!published) {
        for (const node of nodes) this.disposeConstruction(node);
      }
      stage.dispose(false, false);
    }
  }

  private disposeConstruction(node: PlacedNode): void {
    const construction = node.construction;
    if (!construction) return;
    this.constructing.delete(node);
    this.shadows?.remove(construction.site.slab);
    construction.site.dispose();
    for (const material of construction.materials) material.dispose();
  }

  removeChunk(cx: number, cz: number): void {
    const key = `${cx},${cz}`;
    this.cancel(key);
    this.requested.delete(key);
    this.removeNodes(key);
    this.setLotBillboards(key, []);
  }

  /**
   * The nearest building whose model the ray hits, at any LOD: the full model
   * stands in for the batches and instances that are actually drawn.
   */
  pick(
    ray: Ray,
  ): { originX: number; originZ: number; distance: number } | undefined {
    let found:
      { originX: number; originZ: number; distance: number } | undefined;
    for (const nodes of this.chunks.values()) {
      for (const node of nodes) {
        const bounds = modelBounds(node);
        if (!bounds || !ray.intersectsBoxMinMax(bounds.min, bounds.max)) {
          continue;
        }
        for (const mesh of node.casters[0]) {
          const hit = ray.intersectsMesh(mesh, false);
          if (!hit.hit || (found && hit.distance >= found.distance)) continue;
          const { originX, originZ } = node.instance;
          found = { originX, originZ, distance: hit.distance };
        }
      }
    }
    return found;
  }

  /** Box of a drawn building in scene coordinates. */
  buildingBounds(
    originX: number,
    originZ: number,
  ): { min: Vector3; max: Vector3 } | undefined {
    for (const nodes of this.chunks.values()) {
      const node = nodes.find(
        ({ instance }) =>
          instance.originX === originX && instance.originZ === originZ,
      );
      if (node) return modelBounds(node);
    }
    return undefined;
  }

  /** One temporary line batch, only for homes in streamed chunks. */
  highlightHomes(homes: readonly (readonly [number, number])[]): void {
    this.catchment?.dispose();
    this.catchment = undefined;
    if (!homes.length || this.disposed) return;
    const selected = new Set(homes.map(([x, z]) => x + "," + z));
    const lines: Vector3[][] = [];
    const gap = GAME_CONSTANTS.buildingCard.outlineMarginMeters;
    for (const nodes of this.chunks.values())
      for (const node of nodes) {
        const { originX, originZ } = node.instance;
        if (!selected.has(originX + "," + originZ)) continue;
        const bounds = modelBounds(node);
        if (!bounds) continue;
        const { min, max } = bounds;
        const corners = [
          [min.x - gap, min.z - gap],
          [max.x + gap, min.z - gap],
          [max.x + gap, max.z + gap],
          [min.x - gap, max.z + gap],
        ];
        for (const y of [min.y + gap, max.y + gap])
          lines.push(
            [...corners, corners[0]].map(([x, z]) => new Vector3(x, y, z)),
          );
        for (const [x, z] of corners)
          lines.push([
            new Vector3(x, min.y + gap, z),
            new Vector3(x, max.y + gap, z),
          ]);
      }
    if (!lines.length) return;
    const mesh = CreateLineSystem("placement-homes", { lines }, this.scene);
    mesh.isPickable = false;
    mesh.color = Color3.FromHexString("#ffbd36");
    this.catchment = mesh;
    this.catchmentOrigin = [this.originX, this.originZ];
  }

  /** Draws the outline of one building, or removes it. */
  outline(instance: PlacedBuildingInstance | undefined): void {
    this.outlined?.mesh.dispose(false, false);
    this.outlined = undefined;
    if (!instance || this.disposed) return;
    const bounds = this.buildingBounds(instance.originX, instance.originZ);
    const anchor = buildingAnchor(instance, 0, 0);
    const height = bounds
      ? bounds.max.y - anchor.y
      : GAME_CONSTANTS.grid.metersPerTile;
    const mesh = createOutline(this.scene, instance, height);
    this.outlineMaterial ??= outlineMaterial(this.scene);
    mesh.material = this.outlineMaterial;
    this.outlined = { mesh, instance };
    this.positionOutline();
  }

  private positionOutline(): void {
    if (!this.outlined) return;
    const { x, y, z } = buildingAnchor(
      this.outlined.instance,
      this.originX,
      this.originZ,
    );
    this.outlined.mesh.position.set(x, y, z);
  }

  setOrigin(originX: number, originZ: number): void {
    this.originX = originX;
    this.originZ = originZ;
    this.catchment?.position.set(
      this.catchmentOrigin[0] - originX,
      0,
      this.catchmentOrigin[1] - originZ,
    );
    this.positionOutline();
    for (const nodes of this.chunks.values()) {
      for (const node of nodes) this.position(node);
    }
    for (const batch of this.lotVehicleBatches.values()) {
      this.updateLotVehicleMatrices(batch.group);
    }
    for (const batch of this.propBatches.values()) {
      batch.root.position.set(batch.x - originX, 0, batch.z - originZ);
    }
    for (const batch of this.lod2Batches.values()) {
      batch.root.position.set(batch.x - originX, 0, batch.z - originZ);
    }
  }

  async createGhost(instance: PlacedBuildingInstance): Promise<BuildingGhost> {
    const loaded = await this.load(instance.assetId);
    if (this.disposed) throw new Error("Building layer has been disposed.");
    const name = "building-placement-preview";
    const anchor = new TransformNode(name, this.scene);
    const entries = loaded.container.instantiateModelsToScene(
      (source) => `${name}-${source}`,
      false,
      { doNotInstantiate: () => true, predicate: excludeBatchedLod },
    );
    const halfWidth = (instance.width * GAME_CONSTANTS.grid.metersPerTile) / 2;
    const halfDepth = (instance.depth * GAME_CONSTANTS.grid.metersPerTile) / 2;
    for (const root of entries.rootNodes) {
      root.parent = anchor;
      if (root instanceof TransformNode)
        root.position.set(-halfWidth, 0, -halfDepth);
    }
    const near = anchor
      .getDescendants()
      .find((node) => node.name === `${name}-LOD0`);
    const far = anchor
      .getDescendants()
      .find((node) => node.name === `${name}-LOD1`);
    if (!(near instanceof TransformNode) || !(far instanceof TransformNode)) {
      anchor.dispose(false, false);
      throw new Error("Building preview is missing an LOD node.");
    }
    near.setEnabled(false);
    const materials = new Map<StandardMaterial, StandardMaterial>();
    const meshes = new Set<AbstractMesh>();
    for (const mesh of far.getChildMeshes()) {
      if (!(mesh instanceof Mesh) || mesh.getTotalVertices() === 0) continue;
      if (!(mesh.material instanceof StandardMaterial)) {
        anchor.dispose(false, false);
        for (const material of materials.values()) material.dispose();
        throw new Error("Building preview requires standard materials.");
      }
      let material = materials.get(mesh.material);
      if (!material) {
        const source = mesh.material;
        material = new StandardMaterial(`${name}-${source.name}`, this.scene);
        // The ghost keeps its colours in the white world.
        setInfoRole(material, "overlay");
        this.attachFog?.(material);
        material.diffuseTexture = source.diffuseTexture;
        material.diffuseColor.copyFrom(source.diffuseColor);
        material.emissiveColor.copyFrom(source.emissiveColor);
        material.specularColor.copyFrom(source.specularColor);
        material.alpha = GAME_CONSTANTS.building.placementPreviewOpacity;
        material.transparencyMode = Material.MATERIAL_ALPHABLEND;
        material.useAlphaFromDiffuseTexture = source.useAlphaFromDiffuseTexture;
        materials.set(source, material);
      }
      mesh.material = material;
      mesh.isPickable = true;
      mesh.renderOutline = true;
      mesh.outlineWidth = GAME_CONSTANTS.building.placementOutlineWidthMeters;
      mesh.outlineColor = Color3.Gray();
      mesh.layerMask |= buildingLightMask;
      meshes.add(mesh);
    }
    if (meshes.size === 0) {
      anchor.dispose(false, false);
      for (const material of materials.values()) material.dispose();
      throw new Error("Building preview has no LOD1 meshes.");
    }
    return {
      meshes,
      setPosition: (next) => {
        const position = buildingAnchor(next, this.originX, this.originZ);
        anchor.position.set(position.x, position.y, position.z);
        anchor.rotation.y = position.rotationY;
      },
      setValid: (valid) => {
        const color =
          valid === undefined
            ? Color3.Gray()
            : valid
              ? Color3.Green()
              : Color3.Red();
        for (const mesh of meshes) {
          if (mesh instanceof Mesh) mesh.outlineColor = color;
        }
      },
      dispose: () => {
        anchor.dispose(false, false);
        for (const material of materials.values()) material.dispose();
      },
    };
  }

  dispose(): void {
    this.disposed = true;
    this.builds.clear();
    this.requested.clear();
    this.loading.clear();
    for (const key of this.ready.keys()) this.cancel(key);
    for (const key of this.chunks.keys()) {
      this.removeNodes(key);
      this.setLotBillboards(key, []);
    }
    this.kit?.dispose();
    for (const key of this.lotVehicleBatches.keys()) {
      this.removeLotVehicleBatch(key);
    }
    for (const key of this.lod2Batches.keys()) this.removeLod2Batch(key);
    this.lotVehicleMaterial?.dispose();
    this.templates.dispose();
    this.simpleTemplates.dispose();
    this.fill.dispose();
    this.highlightHomes([]);
    this.outline(undefined);
    this.outlineMaterial?.dispose();
    this.lod2Material.dispose();
    for (const asset of this.assets.values()) {
      void asset.then(
        ({ container, materials, transitionMaterials, lod2Mesh }) => {
          container.dispose();
          lod2Mesh?.dispose(false, false);
          materials.dispose();
          for (const material of transitionMaterials) material.dispose();
        },
        () => undefined,
      );
    }
    this.assets.clear();
  }

  private load(assetId: string): Promise<LoadedBuilding> {
    let asset = this.assets.get(assetId);
    if (!asset) {
      const entry = buildingCatalogEntry(assetId);
      if (!entry) throw new Error(`Unknown building asset: ${assetId}`);
      asset = (async () => {
        await import("@babylonjs/loaders/glTF/index.js");
        const [metadata, container] = await Promise.all([
          loadBuildingMetadata(entry.directory),
          LoadAssetContainerAsync(`${entry.directory}/model.glb`, this.scene, {
            pluginOptions: {
              gltf: {
                onParsed: exposeLods,
                extensionOptions: { MSFT_lod: { enabled: false } },
              },
            },
          }),
        ]);
        const materials = new BuildingMaterials(
          this.scene,
          entry.directory,
          metadata,
          `building-${assetId}`,
        );
        for (const mesh of container.meshes) {
          mesh.isPickable = false;
          if (mesh.getTotalVertices() > 0) materials.assign(mesh, true);
        }
        const lod1Root = container.transformNodes.find(
          (node) => node.name === "LOD1",
        );
        if (!(lod1Root instanceof TransformNode)) {
          throw new Error("Building GLB is missing the LOD1 transform node.");
        }
        const lod1Meshes = lod1Root
          .getChildMeshes(false)
          .filter((mesh) => mesh.getTotalVertices() > 0);
        const { sourceMeshes, mergedMeshes } = materials.optimizeLod1(
          lod1Root,
          lod1Meshes,
        );
        const lod0Root = container.transformNodes.find(
          (node) => node.name === "LOD0",
        );
        if (!(lod0Root instanceof TransformNode)) {
          throw new Error("Building GLB is missing the LOD0 transform node.");
        }
        const lod0 = mergeLod0Meshes(
          lod0Root,
          lod0Root
            .getChildMeshes(false)
            .filter(
              (mesh): mesh is Mesh =>
                mesh instanceof Mesh && mesh.getTotalVertices() > 0,
            ),
        );
        const lod2Root = container.transformNodes.find(
          (node) => node.name === "LOD2",
        );
        let lod2Mesh: Mesh | undefined;
        if (lod2Root instanceof TransformNode) {
          const lod2Meshes = lod2Root
            .getChildMeshes(false)
            .filter(
              (mesh): mesh is Mesh =>
                mesh instanceof Mesh && mesh.getTotalVertices() > 0,
            )
            .map((mesh) => mesh.clone(`${assetId}-lod2-template`));
          if (lod2Meshes.length > 0) {
            // Bake the glTF root's handedness conversion even for one mesh.
            lod2Mesh = mergeLod2Template(lod2Meshes) ?? undefined;
            if (!lod2Mesh) {
              throw new Error(`Could not merge building LOD2 ${assetId}.`);
            }
            lod2Mesh.name = `${assetId}-lod2-template`;
            lod2Mesh.setEnabled(false);
          }
        }
        const nearMaterials = new Set(
          lod0Root
            .getChildMeshes()
            .filter((mesh) => mesh.getTotalVertices() > 0)
            .map((mesh) => mesh.material),
        );
        const transitionMaterials: StandardMaterial[] = [];
        const farMaterials = new Set<StandardMaterial>();
        const clones = new Map<StandardMaterial, StandardMaterial>();
        for (const mesh of mergedMeshes) {
          const material = mesh.material;
          if (!(material instanceof StandardMaterial)) {
            throw new Error("Building LOD1 requires standard materials.");
          }
          if (nearMaterials.has(material)) {
            let clone = clones.get(material);
            if (!clone) {
              clone = material.clone(`${material.name}-lod1-dither`);
              if (!clone) throw new Error("Could not clone LOD1 material.");
              clones.set(material, clone);
              transitionMaterials.push(clone);
            }
            mesh.material = clone;
            farMaterials.add(clone);
          } else {
            farMaterials.add(material);
          }
        }
        for (const material of nearMaterials) {
          if (!(material instanceof StandardMaterial)) {
            throw new Error("Building LOD0 requires standard materials.");
          }
          this.attachFog?.(material);
          new BuildingLodDither(material, this.lodBlend, false);
        }
        for (const material of farMaterials) {
          this.attachFog?.(material);
          new BuildingLodDither(material, this.lodBlend, true);
        }
        const mergedSources = new Set<AbstractMesh>([
          ...sourceMeshes,
          ...lod0.sourceMeshes,
        ]);
        container.meshes.splice(
          0,
          container.meshes.length,
          ...new Set([
            ...container.meshes.filter((mesh) => !mergedSources.has(mesh)),
            ...mergedMeshes,
            ...lod0.mergedMeshes,
          ]),
        );
        for (const mesh of container.meshes) {
          mesh.layerMask |= buildingLightMask;
          mesh.receiveShadows = true;
        }
        await materials.ready;
        return {
          container,
          materials,
          metadata,
          lod1Meshes: mergedMeshes,
          lod2Mesh,
          transitionMaterials,
          bodyMeshes: lod0Root
            .getChildMeshes(false)
            .filter(
              (mesh): mesh is Mesh =>
                mesh instanceof Mesh &&
                mesh.getTotalVertices() > 0 &&
                !mesh.name.startsWith("lot_"),
            ),
        };
      })();
      this.assets.set(assetId, asset);
    }
    return asset;
  }

  private *place(
    instance: PlacedBuildingInstance,
    loaded: LoadedBuilding,
    stage: TransformNode,
    transform: Matrix,
    groups: Map<string, PropGroup>,
    billboards: NatureBillboardInstance[],
  ): Generator<void, PlacedNode> {
    const name = `building-${instance.originX},${instance.originZ}`;
    const anchor = new TransformNode(name, this.scene);
    anchor.parent = stage;
    const build = this.activeBuild(instance, loaded);
    const entries = loaded.container.instantiateModelsToScene(
      (source) => `${name}-${source}`,
      false,
      {
        predicate: excludeBatchedLod,
        // Every copy of an asset shares hardware instances of its meshes,
        // except a building under construction with its own clip planes.
        doNotInstantiate: build ? () => true : false,
      },
    );
    const tile = GAME_CONSTANTS.grid.metersPerTile;
    const halfWidth = (instance.width * tile) / 2;
    const halfDepth = (instance.depth * tile) / 2;
    for (const root of entries.rootNodes) {
      root.parent = anchor;
      if (root instanceof TransformNode) {
        root.position.set(-halfWidth, 0, -halfDepth);
      }
    }
    const levels = [0, 1].map((level) =>
      anchor
        .getDescendants()
        .find((node) => node.name === `${name}-LOD${level}`),
    );
    if (
      !(levels[0] instanceof TransformNode) ||
      !(levels[1] instanceof TransformNode)
    ) {
      anchor.dispose(false, false);
      throw new Error("Building instance is missing an LOD node.");
    }
    yield;
    const props = [
      new TransformNode(`${name}-props-0`, this.scene),
      new TransformNode(`${name}-props-1`, this.scene),
    ] as const;
    const vehicles = new TransformNode(`${name}-vehicles-0`, this.scene);
    for (const group of props) group.parent = anchor;
    vehicles.parent = anchor;
    if (build) {
      return this.placeConstruction(instance, build, stage, {
        anchor,
        levels: [levels[0], levels[1]],
        props,
        vehicles,
      });
    }
    const metersPerPixel = GAME_CONSTANTS.grid.metersPerPixel;
    const parked = fillParking(
      loaded.metadata.parking ?? [],
      parkingSeed(this.worldSeed, instance.originX, instance.originZ),
    );
    const localPosition = ([x, y, z]: readonly [number, number, number]) =>
      new Vector3(
        x * metersPerPixel - halfWidth,
        y * metersPerPixel,
        z * metersPerPixel - halfDepth,
      );
    const headingAngle = (heading: keyof typeof sideDirections) => {
      const [dx, dz] = sideDirections[heading];
      return Math.atan2(dx, dz);
    };
    const lotVehicles = parked.map(
      (vehicle, parkingIndex): LotVehiclePlacement => ({
        instance,
        model: vehicle.model,
        paintSeed: vehicle.paintSeed,
        position: localPosition(vehicle.pos_px),
        rotationY: headingAngle(vehicle.heading),
        parkingIndex,
      }),
    );
    const propMeshes: [AbstractMesh[], AbstractMesh[]] = [[], []];
    const propSizeBands: number[] = [];
    const simplePropSizeBands: number[] = [];
    const billboard = (prop: string, position: Vector3, sizeBand: number) => {
      const { x, y, z } = Vector3.TransformCoordinates(position, transform);
      billboards.push({
        prop,
        x,
        y,
        z,
        scale: 1,
        tint: [1, 1, 1],
        groundCover: false,
        sizeBand,
        lot: true,
      });
    };
    for (const [i, tree] of (loaded.metadata.trees ?? []).entries()) {
      const position = localPosition(tree.pos_px);
      for (const level of [0, 1] as const) {
        const templates = level === 0 ? this.templates : this.simpleTemplates;
        const mesh = templates.createTree(
          `${name}-lod${level}-tree-${i}`,
          props[level],
        );
        mesh.position.copyFrom(position);
        propMeshes[level].push(mesh);
      }
      const band = decorationSizeBand(propMeshes[0][i]);
      propSizeBands.push(band);
      simplePropSizeBands.push(band);
      billboard(LEGACY_TREE_BILLBOARD, position, band);
      yield;
    }
    for (const prop of loaded.metadata.props ?? []) {
      const { asset } = prop;
      const position = localPosition(prop.pos_px);
      const rotation = headingAngle(prop.heading);
      let group = groups.get(asset);
      // A static Blender prop needs only one detailed mesh per chunk. Keep
      // individual meshes for animated effects and for non-batched assets.
      if (!group?.near) {
        const mesh = this.templates.createProp(
          `${name}-lod0-prop-${prop.id}`,
          asset,
          props[0],
        );
        mesh.position.copyFrom(position);
        mesh.rotation.y = rotation;
        const band = mesh.getTotalVertices()
          ? decorationSizeBand(mesh)
          : Math.max(
              0,
              ...mesh
                .getChildMeshes()
                .map((effect) => decorationSizeBand(effect)),
            );
        if (isBatchedProp(asset) && mesh.getTotalVertices()) {
          if (!group) {
            group = { matrices: [], sizeBand: band };
            groups.set(asset, group);
          }
          if (!propCatalogEntry(asset)?.effect) {
            group.near = { mesh, meshes: propMeshes[0], bands: propSizeBands };
          }
        } else {
          const simple = this.simpleTemplates.createProp(
            `${name}-lod1-prop-${prop.id}`,
            asset,
            props[1],
          );
          simple.position.copyFrom(position);
          simple.rotation.y = rotation;
          propMeshes[1].push(simple);
          simplePropSizeBands.push(band);
          if (mesh.getTotalVertices()) billboard(asset, position, band);
        }
        if (!group?.near) {
          propMeshes[0].push(mesh);
          propSizeBands.push(band);
        }
      }
      if (group) {
        group.matrices.push(
          Matrix.RotationY(rotation)
            .setTranslation(position)
            .multiply(transform),
        );
        billboard(asset, position, group.sizeBand);
      }
      yield;
    }
    for (const vehicle of lotVehicles) {
      const mesh = this.templates.createVehicle(
        `${name}-lod0-vehicle-${vehicle.parkingIndex}`,
        vehicle.model,
        vehicles,
        vehicle.paintSeed,
      );
      mesh.position.copyFrom(vehicle.position);
      mesh.rotation.y = vehicle.rotationY;
      yield;
    }
    for (const mesh of anchor.getChildMeshes()) {
      mesh.isPickable = false;
      mesh.layerMask |= buildingLightMask;
      mesh.receiveShadows = true;
    }
    const casters = (level: TransformNode) =>
      level
        .getChildMeshes()
        .filter(
          (mesh) => mesh.getTotalVertices() > 0 && !mesh.name.includes("-lot_"),
        );
    const node: PlacedNode = {
      anchor,
      instance,
      levels: [levels[0], levels[1]],
      casters: [casters(levels[0]), casters(levels[1])],
      props,
      propMeshes,
      propSizeBands,
      simplePropSizeBands,
      vehicles,
      lotVehicles,
    };
    return node;
  }

  /** A building under construction: its own clipped body, no lot, props or cars. */
  private placeConstruction(
    instance: PlacedBuildingInstance,
    { start, footprint }: { start: number; footprint: BuildingFootprint },
    stage: TransformNode,
    parts: Pick<PlacedNode, "anchor" | "levels" | "props" | "vehicles">,
  ): PlacedNode {
    const { grid, building } = GAME_CONSTANTS;
    const baseY = buildingAnchor(instance, 0, 0).y;
    const cut = new Plane(0, 1, 0, -baseY);
    // The baked far surfaces merge the lot with the roofs; cut the lot off.
    const lotTop =
      baseY + (building.lotPadHeightPixels + 0.5) * grid.metersPerPixel;
    const materials = new Map<string, StandardMaterial>();
    const casters: [AbstractMesh[], AbstractMesh[]] = [[], []];
    for (const level of [0, 1] as const) {
      for (const mesh of parts.levels[level].getChildMeshes()) {
        mesh.isPickable = false;
        mesh.layerMask |= buildingLightMask;
        mesh.receiveShadows = true;
        if (!mesh.getTotalVertices()) continue;
        if (mesh.name.includes("-lot_")) {
          mesh.setEnabled(false);
          continue;
        }
        const source = mesh.material;
        if (!(source instanceof StandardMaterial)) {
          throw new Error("Building construction requires standard materials.");
        }
        const surfaces = level === 1 && mesh.name.endsWith("surfaces");
        const key = `${level},${surfaces},${source.uniqueId}`;
        let material = materials.get(key);
        if (!material) {
          material = clippedMaterial(source, this.scene, cut);
          if (surfaces) material.clipPlane2 = new Plane(0, -1, 0, lotTop);
          this.attachFog?.(material);
          new BuildingLodDither(material, this.lodBlend, level === 1);
          materials.set(key, material);
        }
        mesh.material = material;
        casters[level].push(mesh);
      }
    }
    this.kit ??= new ConstructionKit(
      this.scene,
      buildingLightMask,
      this.attachFog,
    );
    const site = new ConstructionSite(
      this.kit,
      parts.anchor.name,
      footprint,
      instance.width * grid.metersPerTile,
      instance.depth * grid.metersPerTile,
      // Cranes of neighbouring sites should not point the same way.
      (instance.originX * 7 + instance.originZ * 13) % 6,
    );
    site.root.parent = stage;
    const node: PlacedNode = {
      ...parts,
      instance,
      casters,
      propMeshes: [[], []],
      propSizeBands: [],
      simplePropSizeBands: [],
      lotVehicles: [],
      construction: {
        site,
        start,
        height: footprint.height,
        baseY,
        cut,
        materials: [...materials.values()],
        finished: false,
        rebuilding: false,
      },
    };
    this.setSiteCasters(node, true);
    return node;
  }

  private updateLod(node: PlacedNode): void {
    const lod = this.shownLod;
    const construction = node.construction;
    if (lod === 2) {
      for (const level of [0, 1] as const) {
        node.props[level].setEnabled(false);
        // A construction keeps its clipped far model instead of the chunk batch.
        node.levels[level].setEnabled(
          construction !== undefined && level === 1,
        );
      }
      construction?.site.setDetailed(false);
      node.vehicles.setEnabled(false);
      if (node.casterLod !== 2) {
        this.removeCasters(node);
        node.casterLod = 2;
      }
      return;
    }
    construction?.site.setDetailed(true);
    const bands =
      this.propLod === 0 ? node.propSizeBands : node.simplePropSizeBands;
    node.propMeshes[this.propLod]?.forEach((mesh, index) =>
      mesh.setEnabled(bands[index] > this.propCullBand),
    );
    for (const level of [0, 1] as const) {
      node.props[level].setEnabled(level === this.propLod);
      node.levels[level].setEnabled(
        level === 0 ? this.lodBlend.fraction < 1 : this.lodBlend.fraction > 0,
      );
    }
    node.vehicles.setEnabled(this.vehicleLod === 0);
    if (node.casterLod !== lod) {
      this.removeCasters(node);
      for (const mesh of node.casters[lod]) this.shadows?.add(mesh);
      node.casterLod = lod;
    }
  }

  private removeCasters(node: PlacedNode): void {
    if (node.casterLod === undefined || node.casterLod === 2) return;
    for (const mesh of node.casters[node.casterLod]) this.shadows?.remove(mesh);
  }

  private position({ anchor, instance, construction }: PlacedNode): void {
    const { x, y, z, rotationY } = buildingAnchor(
      instance,
      this.originX,
      this.originZ,
    );
    construction?.site.root.position.set(x, y, z);
    if (construction) construction.site.root.rotation.y = rotationY;
    // Buildings move only on an origin shift, so their matrices stay frozen.
    const subtree = [anchor, ...anchor.getDescendants()] as TransformNode[];
    for (const node of subtree) node.unfreezeWorldMatrix();
    anchor.position.set(x, y, z);
    anchor.rotation.y = rotationY;
    // Preorder: every parent is refreshed before its children.
    for (const node of subtree) node.freezeWorldMatrix();
  }

  private removeNodes(key: string): void {
    this.cancelDrawCheck.get(key)?.();
    for (const node of this.chunks.get(key) ?? []) {
      this.removeCasters(node);
      node.anchor.dispose(false, false);
      this.disposeConstruction(node);
    }
    this.removeLotVehicleBatch(key);
    this.propBatches.get(key)?.root.dispose(false, false);
    this.propBatches.delete(key);
    this.removeLod2Batch(key);
    if (this.chunks.delete(key) && !this.disposed) this.reportCount();
  }

  private removeLod2Batch(key: string): void {
    const store = infoDataStore(this.scene);
    for (const origin of this.claimed.get(key) ?? [])
      store?.releaseBuilding(origin);
    this.claimed.delete(key);
    if (this.spots.delete(key)) this.spotsVersion++;
    const batch = this.lod2Batches.get(key);
    if (!batch) return;
    this.shadows?.remove(batch.mesh);
    batch.root.dispose(false, false);
    this.lod2Batches.delete(key);
  }

  private *prepareLod2(
    x: number,
    z: number,
    nodes: readonly Pick<PlacedNode, "instance">[],
    loaded: readonly LoadedBuilding[],
  ): Generator<void, PreparedLod2[]> {
    const parts: PreparedLod2[] = [];
    const tile = GAME_CONSTANTS.grid.metersPerTile;
    for (const [index, node] of nodes.entries()) {
      const template = loaded[index]?.lod2Mesh;
      // A building under construction is drawn on its own, not in the batch.
      if (!template || this.activeBuild(node.instance, loaded[index])) continue;
      const halfWidth = (node.instance.width * tile) / 2;
      const halfDepth = (node.instance.depth * tile) / 2;
      const anchor = buildingAnchor(node.instance, x, z);
      const offset = Vector3.TransformCoordinates(
        new Vector3(-halfWidth, 0, -halfDepth),
        Matrix.RotationY(anchor.rotationY),
      );
      // Bake the instance into CPU data, without creating/uploading a
      // temporary Babylon mesh and geometry for every LOD2 building.
      const data = VertexData.ExtractFromMesh(template, false, true);
      data.transform(
        Matrix.RotationY(anchor.rotationY).setTranslationFromFloats(
          anchor.x + offset.x,
          anchor.y + offset.y,
          anchor.z + offset.z,
        ),
      );
      const origin = `${node.instance.originX},${node.instance.originZ}`;
      const global = buildingAnchor(node.instance, 0, 0);
      parts.push({
        data,
        sideOrientation: template.sideOrientation,
        baseY: anchor.y,
        spot: {
          origin,
          x: global.x,
          z: global.z,
          roofY: anchor.y + template.getBoundingInfo().boundingBox.maximum.y,
        },
      });
      yield;
    }
    return parts;
  }

  private buildLod2Batch(
    key: string,
    x: number,
    z: number,
    parts: readonly PreparedLod2[],
  ): void {
    if (!parts.length) return;
    // Claim slots only at publication: a previous version may own them
    // throughout the preparation, and an evicted version must never own any.
    const claimed: string[] = [];
    this.claimed.set(key, claimed);
    const store = infoDataStore(this.scene);
    for (const {
      data,
      baseY,
      spot: { origin },
    } of parts) {
      const slot = store?.claimBuilding(origin) ?? 0;
      if (slot) claimed.push(origin);
      encodeBaseFade(data, baseY, slot);
    }
    const data = parts[0].data;
    if (parts.length > 1)
      data.merge(
        parts.slice(1).map((part) => part.data),
        true,
      );
    const merged = new Mesh(`building-lod2-${key}`, this.scene);
    // VertexData preserves indices, not the GLB front-face convention.
    merged.sideOrientation = parts[0].sideOrientation;
    try {
      data.applyToMesh(merged);
    } catch (error) {
      merged.dispose();
      throw error;
    }
    merged.material = this.lod2Material;
    merged.useVertexColors = true;
    merged.hasVertexAlpha = false;
    merged.isPickable = false;
    merged.receiveShadows = false;
    merged.layerMask |= buildingLightMask;
    const root = new TransformNode(`building-lod2-root-${key}`, this.scene);
    root.position.set(x - this.originX, 0, z - this.originZ);
    merged.parent = root;
    root.setEnabled(this.shownLod === 2);
    const batch = { root, mesh: merged, x, z };
    this.lod2Batches.set(key, batch);
    this.spots.set(
      key,
      parts.map(({ spot }) => spot),
    );
    this.spotsVersion++;
    if (this.infoWhite) this.castLod2(batch);
    prewarmForInfoWhite(this.lod2Material, merged);
  }

  private *buildPropBatch(
    key: string,
    x: number,
    z: number,
    stage: TransformNode,
    groups: ReadonlyMap<string, PropGroup>,
  ): Generator<void, ChunkPropBatch | undefined> {
    if (!groups.size) return;
    const root = new TransformNode(`building-chunk-${key}-props-1`, this.scene);
    root.parent = stage;
    const batch: ChunkPropBatch = { root, groups: [], x, z };
    for (const [asset, { matrices, sizeBand, near }] of groups) {
      const buffer = new Float32Array(matrices.length * 16);
      matrices.forEach((matrix, i) => matrix.copyToArray(buffer, i * 16));
      for (const lod of [1, 0] as const) {
        const name = `building-chunk-${key}-props-${lod}-${asset}`;
        let mesh: Mesh;
        if (lod === 1) {
          mesh = this.simpleTemplates.createProp(
            name,
            asset,
            root,
            true,
          ) as Mesh;
        } else {
          if (!near) continue;
          if (matrices.length === 1) {
            near.meshes.push(near.mesh);
            near.bands.push(sizeBand);
            continue;
          }
          // Thin instances need their own mesh, not a shared-template instance.
          const source = near.mesh as InstancedMesh;
          mesh = source.sourceMesh.clone(name, root);
          mesh.setEnabled(true);
          source.dispose();
        }
        mesh.layerMask |= buildingLightMask;
        mesh.receiveShadows = true;
        mesh.makeGeometryUnique();
        mesh.thinInstanceSetBuffer("matrix", buffer, 16, true);
        batch.groups.push({ mesh, sizeBand, lod });
        yield;
      }
    }
    return batch;
  }

  private updatePropBatch(batch: ChunkPropBatch): void {
    batch.root.setEnabled(this.propLod !== 2 && this.shownLod !== 2);
    if (!batch.root.isEnabled()) return;
    for (const { mesh, sizeBand, lod } of batch.groups) {
      // Every placement in a group has the same template and unit scale.
      mesh.setEnabled(this.propLod === lod && sizeBand > this.propCullBand);
    }
  }

  private createLotVehicleBatch(
    key: string,
    placements: readonly LotVehiclePlacement[],
    stage: TransformNode,
  ): ChunkLotVehicleBatch | undefined {
    if (placements.length === 0) return;

    const sorted = [...placements].sort(
      (a, b) =>
        a.instance.originX - b.instance.originX ||
        a.instance.originZ - b.instance.originZ ||
        a.parkingIndex - b.parkingIndex,
    );

    const root = new TransformNode(
      `building-chunk-${key}-vehicles-1`,
      this.scene,
    );
    root.parent = stage;
    // One unit rectangle per chunk; footprint and color are per instance.
    const { mesh, material } = createVehicleRect(
      this.scene,
      `building-chunk-${key}-vehicle-rects`,
      1,
      1,
    );
    this.lotVehicleMaterial ??= material;
    if (material !== this.lotVehicleMaterial) material.dispose();
    mesh.material = this.lotVehicleMaterial;
    mesh.bakeCurrentTransformIntoVertices();
    mesh.parent = root;
    mesh.setEnabled(true);
    const group: LotVehicleInstanceGroup = {
      mesh,
      placements: sorted,
      matrices: new Float32Array(sorted.length * 16),
    };
    const colors = new Float32Array(sorted.length * 4);
    for (const [index, { model, paintSeed }] of sorted.entries()) {
      const shape = vehicleShapeIndex(model);
      vehicleRectColorToRef(
        this.scene,
        shape,
        vehiclePaint(shape, paintSeed),
        colors,
        index * 4,
      );
    }
    this.writeLotVehicleMatrices(group);
    mesh.thinInstanceSetBuffer("matrix", group.matrices, 16, false);
    mesh.thinInstanceSetBuffer("color", colors, 4, true);
    mesh.thinInstanceCount = sorted.length;
    mesh.thinInstanceRefreshBoundingInfo(true);
    return { root, group };
  }

  private updateLotVehicleMatrices(group: LotVehicleInstanceGroup): void {
    this.writeLotVehicleMatrices(group);
    group.mesh.thinInstanceBufferUpdated("matrix");
    group.mesh.thinInstanceRefreshBoundingInfo(true);
  }

  private writeLotVehicleMatrices(group: LotVehicleInstanceGroup): void {
    for (const [index, placement] of group.placements.entries()) {
      const building = buildingAnchor(
        placement.instance,
        this.originX,
        this.originZ,
      );
      const buildingRotation = Matrix.RotationY(building.rotationY);
      const position = Vector3.TransformCoordinates(
        placement.position,
        buildingRotation,
      );
      position.addInPlace(new Vector3(building.x, building.y, building.z));
      const rotation = Quaternion.RotationYawPitchRoll(
        building.rotationY + placement.rotationY,
        0,
        0,
      );
      const shape = VEHICLE_SHAPES[vehicleShapeIndex(placement.model)]!;
      Matrix.Compose(
        new Vector3(shape.width, 1, shape.length),
        rotation,
        position,
      ).copyToArray(group.matrices, index * 16);
    }
  }

  private removeLotVehicleBatch(key: string): void {
    const batch = this.lotVehicleBatches.get(key);
    if (!batch) return;
    batch.root.dispose(false, false);
    this.lotVehicleBatches.delete(key);
  }

  /** Wait for a frame with compiled shaders and loaded textures, unless evicted first. */
  private reportWhenDrawn(key: string, nodes: readonly PlacedNode[]): void {
    const meshes = nodes
      .flatMap(({ anchor }) => anchor.getChildMeshes(false))
      .filter((mesh) => mesh.getTotalVertices() > 0);
    let ready = false;
    const observer = this.scene.onAfterRenderObservable.add(() => {
      if (ready) {
        cancel();
        this.reportCount();
        return;
      }
      ready = meshes.every((mesh) => {
        if (mesh.isDisposed() || !mesh.isEnabled()) return true;
        // InstancedMesh reports ready unconditionally; check its source shader.
        return mesh instanceof InstancedMesh
          ? mesh.sourceMesh.isReady(true, true)
          : mesh.isReady(true);
      });
    });
    const cancel = () => {
      this.scene.onAfterRenderObservable.remove(observer);
      this.cancelDrawCheck.delete(key);
    };
    this.cancelDrawCheck.set(key, cancel);
  }
  private reportCount(): void {
    let count = 0;
    for (const nodes of this.chunks.values()) count += nodes.length;
    this.onRenderedCount(count);
  }
}
