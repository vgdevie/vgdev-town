/** Renders placed buildings from streamed chunks with their lot props and parked vehicles. */
// spec: 16#отображение
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader.js";
import type { AssetContainer } from "@babylonjs/core/assetContainer.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { fillParking, parkingSeed } from "@vgdev/building-gen/lot";
import {
  BuildingMaterials,
  LotPropTemplates,
  loadBuildingMetadata,
  placeLotProps,
  sideDirections,
  type BuildingMetadata,
  type PointPx,
} from "./building-assets";
import { buildingCatalogEntry } from "./building-catalog";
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

interface LoadedBuilding {
  container: AssetContainer;
  materials: BuildingMaterials;
  metadata: BuildingMetadata;
  lod1Meshes: readonly Mesh[];
}

interface PlacedNode {
  anchor: TransformNode;
  instance: PlacedBuildingInstance;
  levels: readonly [TransformNode, TransformNode];
  props: readonly [TransformNode, TransformNode];
  propMeshes: readonly Mesh[][];
  propSizeBands: readonly number[];
  vehicles: readonly [TransformNode, TransformNode];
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

// MSFT_lod progressively replaces meshes after loading; expose both roots before cloning.
function exposeLods({ json }: { json: object }): void {
  const gltf = json as {
    scene: number;
    scenes: { nodes: number[] }[];
    nodes: { name?: string }[];
  };
  gltf.scenes[gltf.scene].nodes = ["LOD0", "LOD1"].map((name) => {
    const index = gltf.nodes.findIndex((node) => node.name === name);
    if (index < 0) throw new Error(`Building GLB is missing ${name}`);
    return index;
  });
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

export class BuildingLayer {
  private readonly assets = new Map<string, Promise<LoadedBuilding>>();
  private readonly chunks = new Map<string, PlacedNode[]>();
  private readonly versions = new Map<string, number>();
  private readonly templates: LotPropTemplates;
  private readonly simpleTemplates: LotPropTemplates;
  private lod: 0 | 1 = 0;
  private propLod: DecorationLod = 0;
  private propCullBand = 0;
  private vehicleLod: 0 | 1 = 0;
  private originX = 0;
  private originZ = 0;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly worldSeed: number,
    private readonly onError: (error: Error) => void,
    private readonly setLotBillboards: (
      key: string,
      billboards: readonly NatureBillboardInstance[],
    ) => void,
    private readonly onRenderedCount: (count: number) => void = () => {},
  ) {
    this.templates = new LotPropTemplates(scene);
    this.simpleTemplates = new LotPropTemplates(scene, true);
  }

  setViewHeight(
    height: number,
    viewportHeight: number,
    buildingThreshold: number = GAME_CONSTANTS.building.lodViewHeightMeters,
    propThreshold: number = GAME_CONSTANTS.vegetation.lodViewHeightMeters,
    vehicleThreshold: number = GAME_CONSTANTS.traffic.vehicleRender
      .rectLodViewHeightMeters,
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
      vehicleThreshold <= 0
    ) {
      throw new RangeError(
        "Building LOD view heights must be finite and positive.",
      );
    }
    const lod = buildingLod(height, this.lod, buildingThreshold);
    const propLod = decorationLod(height, this.propLod, propThreshold);
    const propCullBand = decorationCullBand(
      height,
      viewportHeight,
      this.propCullBand,
    );
    const vehicleLod = buildingLod(height, this.vehicleLod, vehicleThreshold);
    if (
      lod === this.lod &&
      propLod === this.propLod &&
      propCullBand === this.propCullBand &&
      vehicleLod === this.vehicleLod
    )
      return;
    this.lod = lod;
    this.propLod = propLod;
    this.propCullBand = propCullBand;
    this.vehicleLod = vehicleLod;
    for (const nodes of this.chunks.values()) {
      for (const node of nodes) this.updateLod(node);
    }
  }

  /** Placed buildings and active LOD levels, for performance diagnostics. */
  get diagnostics(): {
    buildings: number;
    buildingLod: 0 | 1;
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

  /** Replaces the buildings whose origin lies in chunk `(cx, cz)`. */
  setChunk(
    cx: number,
    cz: number,
    instances: readonly PlacedBuildingInstance[],
  ): void {
    if (this.disposed) return;
    const key = `${cx},${cz}`;
    const version = (this.versions.get(key) ?? 0) + 1;
    this.versions.set(key, version);
    const known = instances.filter((instance) =>
      buildingCatalogEntry(instance.assetId),
    );
    if (known.length === 0) {
      this.removeNodes(key);
      this.setLotBillboards(key, []);
      return;
    }
    void Promise.all(known.map((instance) => this.load(instance.assetId)))
      .then((loaded) => {
        if (this.disposed || this.versions.get(key) !== version) return;
        this.removeNodes(key);
        const nodes = known.map((instance, index) =>
          this.place(instance, loaded[index]),
        );
        this.chunks.set(key, nodes);
        const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
        this.setLotBillboards(
          key,
          nodes.flatMap(({ instance, propMeshes, propSizeBands }, index) => {
            const { x, y, z, rotationY } = buildingAnchor(
              instance,
              cx * size,
              cz * size,
            );
            const transform = Matrix.RotationY(rotationY);
            transform.setTranslationFromFloats(x, y, z);
            const { trees, props } = loaded[index].metadata;
            const ids = [
              ...(trees ?? []).map(() => LEGACY_TREE_BILLBOARD),
              ...(props ?? []).map(({ asset }) => asset),
            ];
            return propMeshes[0].map((mesh, i): NatureBillboardInstance => {
              const { x, y, z } = Vector3.TransformCoordinates(
                mesh.position,
                transform,
              );
              return {
                prop: ids[i],
                x,
                y,
                z,
                scale: 1,
                tint: [1, 1, 1],
                groundCover: false,
                sizeBand: propSizeBands[i],
              };
            });
          }),
        );
        void this.whenDrawn(nodes).then(() => {
          if (this.chunks.get(key) === nodes) this.reportCount();
        });
      })
      .catch((error: unknown) =>
        this.onError(error instanceof Error ? error : new Error(String(error))),
      );
  }

  removeChunk(cx: number, cz: number): void {
    const key = `${cx},${cz}`;
    this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
    this.removeNodes(key);
    this.setLotBillboards(key, []);
  }

  setOrigin(originX: number, originZ: number): void {
    this.originX = originX;
    this.originZ = originZ;
    for (const nodes of this.chunks.values()) {
      for (const node of nodes) this.position(node);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const key of this.chunks.keys()) {
      this.removeNodes(key);
      this.setLotBillboards(key, []);
    }
    this.templates.dispose();
    this.simpleTemplates.dispose();
    for (const asset of this.assets.values()) {
      void asset.then(
        ({ container, materials }) => {
          container.dispose();
          materials.dispose();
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
        const mergedSources = new Set<AbstractMesh>(sourceMeshes);
        container.meshes.splice(
          0,
          container.meshes.length,
          ...container.meshes.filter((mesh) => !mergedSources.has(mesh)),
          ...mergedMeshes,
        );
        await materials.ready;
        return { container, materials, metadata, lod1Meshes: mergedMeshes };
      })();
      this.assets.set(assetId, asset);
    }
    return asset;
  }

  private place(
    instance: PlacedBuildingInstance,
    loaded: LoadedBuilding,
  ): PlacedNode {
    const name = `building-${instance.originX},${instance.originZ}`;
    const anchor = new TransformNode(name, this.scene);
    const entries = loaded.container.instantiateModelsToScene(
      (source) => `${name}-${source}`,
      false,
      {
        doNotInstantiate: (mesh) =>
          !loaded.lod1Meshes.some((template) => template === mesh),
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
    const props = [
      new TransformNode(`${name}-props-0`, this.scene),
      new TransformNode(`${name}-props-1`, this.scene),
    ] as const;
    const vehicles = [
      new TransformNode(`${name}-vehicles-0`, this.scene),
      new TransformNode(`${name}-vehicles-1`, this.scene),
    ] as const;
    for (const group of props) group.parent = anchor;
    vehicles[0].parent = anchor;
    vehicles[1].parent = anchor;
    const metersPerPixel = GAME_CONSTANTS.grid.metersPerPixel;
    const parked = fillParking(
      loaded.metadata.parking ?? [],
      parkingSeed(this.worldSeed, instance.originX, instance.originZ),
    );
    const propMeshes = ([0, 1] as const).map((level) => {
      const templates = level === 0 ? this.templates : this.simpleTemplates;
      const position = ([x, y, z]: readonly [number, number, number]) =>
        new Vector3(
          x * metersPerPixel - halfWidth,
          y * metersPerPixel,
          z * metersPerPixel - halfDepth,
        );
      const rotation = (heading: keyof typeof sideDirections) => {
        const [dx, dz] = sideDirections[heading];
        return Math.atan2(dx, dz);
      };
      const meshes = placeLotProps(
        templates,
        { trees: loaded.metadata.trees, props: loaded.metadata.props },
        position,
        rotation,
        props[level],
        `${name}-lod${level}`,
      );
      placeLotProps(
        templates,
        {
          vehicles: parked.map((vehicle) => ({
            model: vehicle.model,
            pos_px: [...vehicle.pos_px] as PointPx,
            heading: vehicle.heading,
          })),
        },
        position,
        rotation,
        vehicles[level],
        `${name}-lod${level}`,
      );
      return meshes;
    });
    for (const mesh of anchor.getChildMeshes()) mesh.isPickable = false;
    const node: PlacedNode = {
      anchor,
      instance,
      levels: [levels[0], levels[1]],
      props,
      propMeshes,
      propSizeBands: propMeshes[0].map((mesh) => decorationSizeBand(mesh)),
      vehicles,
    };
    this.position(node);
    this.updateLod(node);
    return node;
  }

  private updateLod(node: PlacedNode): void {
    node.propMeshes[this.propLod]?.forEach((mesh, index) =>
      mesh.setEnabled(node.propSizeBands[index] > this.propCullBand),
    );
    for (const level of [0, 1] as const) {
      node.props[level].setEnabled(level === this.propLod);
      node.levels[level].setEnabled(level === this.lod);
      node.vehicles[level].setEnabled(level === this.vehicleLod);
    }
  }

  private position({ anchor, instance }: PlacedNode): void {
    const { x, y, z, rotationY } = buildingAnchor(
      instance,
      this.originX,
      this.originZ,
    );
    anchor.position.set(x, y, z);
    anchor.rotation.y = rotationY;
  }

  private removeNodes(key: string): void {
    for (const { anchor } of this.chunks.get(key) ?? []) {
      anchor.dispose(false, false);
    }
    if (this.chunks.delete(key) && !this.disposed) this.reportCount();
  }

  /** Resolves after the first frame in which every placed mesh had compiled shaders and loaded textures. */
  private whenDrawn(nodes: readonly PlacedNode[]): Promise<void> {
    const meshes = nodes
      .flatMap(({ anchor }) => anchor.getChildMeshes(false))
      .filter((mesh) => mesh.getTotalVertices() > 0);
    return new Promise((resolve) => {
      let ready = false;
      const observer = this.scene.onAfterRenderObservable.add(() => {
        if (ready || this.disposed) {
          this.scene.onAfterRenderObservable.remove(observer);
          resolve();
          return;
        }
        ready = meshes.every(
          (mesh) =>
            mesh.isDisposed() || !mesh.isEnabled() || mesh.isReady(true),
        );
      });
    });
  }
  private reportCount(): void {
    let count = 0;
    for (const nodes of this.chunks.values()) count += nodes.length;
    this.onRenderedCount(count);
  }
}
