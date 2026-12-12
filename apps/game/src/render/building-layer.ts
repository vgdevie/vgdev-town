/** Renders placed buildings from streamed chunks with their lot trees and parked vehicles. */
// spec: 16#отображение
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader.js";
import type { AssetContainer } from "@babylonjs/core/assetContainer.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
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
import type { PlacedBuildingInstance } from "../streaming/chunk-buildings";

interface LoadedBuilding {
  container: AssetContainer;
  materials: BuildingMaterials;
  metadata: BuildingMetadata;
}

interface PlacedNode {
  anchor: TransformNode;
  instance: PlacedBuildingInstance;
  loaded: LoadedBuilding;
}

type Lod = 0 | 1 | 2;

export function buildingLod(viewHeight: number, current: Lod): Lod {
  const {
    boxViewHeightMeters,
    simplifiedViewHeightMeters,
    lodHysteresisFraction,
  } = GAME_CONSTANTS.building;
  const release = 1 - lodHysteresisFraction;
  const far = boxViewHeightMeters * (current === 2 ? release : 1);
  const middle = simplifiedViewHeightMeters * (current !== 0 ? release : 1);
  return viewHeight >= far ? 2 : viewHeight >= middle ? 1 : 0;
}

// Load all generated roots together instead of letting MSFT_lod replace them asynchronously.
function exposeLods({ json }: { json: object }): void {
  const gltf = json as {
    scene: number;
    scenes: { nodes: number[] }[];
    nodes: { name: string }[];
  };
  gltf.scenes[gltf.scene].nodes = ["LOD0", "LOD1", "LOD2"].map((name) => {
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
  private lod: Lod = 0;
  private originX = 0;
  private originZ = 0;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly worldSeed: number,
    private readonly onError: (error: Error) => void,
    private readonly onRenderedCount: (count: number) => void = () => {},
  ) {
    this.templates = new LotPropTemplates(scene);
    this.simpleTemplates = new LotPropTemplates(scene, true);
  }

  setViewHeight(height: number): void {
    const next = buildingLod(height, this.lod);
    if (next === this.lod) return;
    this.lod = next;
    for (const nodes of this.chunks.values()) {
      for (const node of nodes) {
        for (const child of node.anchor.getChildren())
          child.dispose(false, false);
        this.populate(node);
      }
    }
  }

  /** Replaces the buildings whose origin lies in chunk `(cx, cz)`. */
  setChunk(
    cx: number,
    cz: number,
    instances: readonly PlacedBuildingInstance[],
  ): void {
    const key = `${cx},${cz}`;
    const version = (this.versions.get(key) ?? 0) + 1;
    this.versions.set(key, version);
    const known = instances.filter((instance) =>
      buildingCatalogEntry(instance.assetId),
    );
    if (known.length === 0) {
      this.removeNodes(key);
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
    for (const key of [...this.chunks.keys()]) this.removeNodes(key);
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
        await materials.ready;
        return { container, materials, metadata };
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
    const node = { anchor, instance, loaded };
    this.position(node);
    this.populate(node);
    return node;
  }

  private populate({ anchor, instance, loaded }: PlacedNode): void {
    const name = anchor.name;
    const level = `LOD${this.lod}`;
    const entries = loaded.container.instantiateModelsToScene(
      (source) => `${name}-${source}`,
      false,
      {
        doNotInstantiate: true,
        predicate: (node) =>
          !node.name.startsWith("LOD") || node.name === level,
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
    if (this.lod === 2) return;
    const metersPerPixel = GAME_CONSTANTS.grid.metersPerPixel;
    const parked = fillParking(
      loaded.metadata.parking ?? [],
      parkingSeed(this.worldSeed, instance.originX, instance.originZ),
    );
    placeLotProps(
      this.lod === 0 ? this.templates : this.simpleTemplates,
      {
        trees: loaded.metadata.trees,
        vehicles: parked.map((vehicle) => ({
          model: vehicle.model,
          pos_px: [...vehicle.pos_px] as PointPx,
          heading: vehicle.heading,
        })),
      },
      ([x, y, z]) =>
        new Vector3(
          x * metersPerPixel - halfWidth,
          y * metersPerPixel,
          z * metersPerPixel - halfDepth,
        ),
      (heading) => {
        const [dx, dz] = sideDirections[heading];
        return Math.atan2(dx, dz);
      },
      anchor,
      name,
    );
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
        ready = meshes.every((mesh) => mesh.isDisposed() || mesh.isReady(true));
      });
    });
  }
  private reportCount(): void {
    let count = 0;
    for (const nodes of this.chunks.values()) count += nodes.length;
    this.onRenderedCount(count);
  }
}
