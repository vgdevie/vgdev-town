/** Coordinates terrain, water, road, and prop meshes for loaded chunks. */
// spec: 14#загрузка и выгрузка чанков
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import {
  Matrix,
  Quaternion,
  Vector3,
} from "@babylonjs/core/Maths/math.vector.js";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { GAME_CONSTANTS, type RoadProfileId } from "@vgdev/shared";
import {
  createChunkTerrainMaterial,
  composeChunkTerrainTexture,
  type ChunkTerrainTexture,
  createWallMaterial,
  type TerrainArt,
} from "../render/terrain-material";
import type { TerrainGeometry } from "./terrain-geometry";
import { createWaterMaterial } from "../render/water-material";
import { prewarmForInfoWhite } from "../render/info-white";
import { generateNaturePlacements } from "./vegetation";
import { NaturePropTemplates } from "../render/nature-props";
import {
  NatureBillboardBatch,
  type NatureBillboardInstance,
} from "../render/nature-billboards";
import {
  decorationCullBand,
  decorationLod,
  decorationSizeBand,
  type DecorationLod,
} from "../render/decoration-lod";
import { propCatalogEntry } from "../../../../assets/props/catalog.mts";
import type { WaterGeometry } from "./water-geometry";
import type { WallGeometry } from "./wall-geometry";
import type { ShadowCasters } from "../render/terrain-shadows";
import {
  createRoadMaterial,
  muteRoadMaterial,
  setRoadLevelMaterialIndices,
} from "../render/road-material";
import type {
  RoadGeometry,
  RoadLevelGroup,
  RoadWallGeometry,
} from "./road-geometry";
import { planChunks, type CameraFootprint } from "./chunk-plan";

interface RenderedRoads {
  mesh: Mesh;
  material: MultiMaterial;
  materials: readonly [StandardMaterial, StandardMaterial];
  textures: readonly [RawTexture];
  textureIndices: Uint8Array;
  levelGroups: readonly RoadLevelGroup[];
}

interface NatureMesh {
  mesh: Mesh;
  lod: Exclude<DecorationLod, 2>;
  groundCover: boolean;
  sizeBand: number;
}

interface RenderedChunk {
  cx: number;
  cz: number;
  ground: Mesh;
  water: Mesh | undefined;
  walls: Mesh | undefined;
  roads: RenderedRoads | undefined;
  roadBarriers: Mesh | undefined;
  bridgeSurface: RenderedRoads | undefined;
  bridgeBarriers: Mesh | undefined;
  bridgeStructure: Mesh | undefined;
  nature: NatureMesh[];
  naturePlacements: NatureBillboardInstance[];
  natureBillboards: NatureBillboardBatch | undefined;
  border: LinesMesh;
  material: StandardMaterial;
  texture: RawTexture;
  surfaceHalo: Uint8Array;
  waterMask: Uint8Array;
  vegetationSuppression: Uint8Array;
}

export class ChunkMeshSet {
  private readonly groundMeshes = new WeakSet<AbstractMesh>();
  private readonly roadProfiles = new WeakMap<
    AbstractMesh,
    readonly RoadProfileId[]
  >();
  private readonly roadLevelGroups = new WeakMap<
    AbstractMesh,
    readonly RoadLevelGroup[]
  >();
  private readonly chunks = new Map<string, RenderedChunk>();
  private readonly loadingCoverage = new Map<string, Mesh>();
  private readonly lotBillboards = new Map<
    string,
    readonly NatureBillboardInstance[]
  >();
  private originX = 0;
  private originZ = 0;
  private bordersVisible = true;
  private textureFilter: "pixel" | "smooth" = "pixel";
  private anisotropy: number = GAME_CONSTANTS.graphics.defaultAnisotropyLevel;
  private readonly waterArt: ReturnType<typeof createWaterMaterial>;
  private readonly wallArt: ReturnType<typeof createWallMaterial>;
  private readonly concreteArt: ReturnType<typeof createWallMaterial>;
  private readonly mutedRoadWallArt: ReturnType<typeof createWallMaterial>;
  private readonly roadWallMaterial: MultiMaterial;
  private readonly roadWallGroups = new WeakMap<
    Mesh,
    readonly RoadLevelGroup[]
  >();
  private readonly natureTemplates: NaturePropTemplates;
  private natureLod: DecorationLod = 0;
  private groundCoverHidden = false;
  private natureCullBand = 0;
  private infoWhite = false;
  private selectedRoadLevel = 0;
  private treeDensityPercent: number;
  private readonly pendingNature = new Map<string, Generator<void>>();

  constructor(
    private readonly scene: Scene,
    template: Mesh,
    private readonly art: TerrainArt,
    private readonly shadows?: ShadowCasters,
    private readonly seed: bigint = 0n,
    treeDensityPercent: number = GAME_CONSTANTS.vegetation
      .defaultDensityPercent,
    private readonly mapTiles: number = 0,
  ) {
    this.validateTreeDensity(treeDensityPercent);
    this.treeDensityPercent = treeDensityPercent;
    template.setEnabled(false);
    this.waterArt = createWaterMaterial(scene, art);
    this.wallArt = createWallMaterial(scene, art);
    this.concreteArt = createWallMaterial(scene, art, true);
    this.mutedRoadWallArt = createWallMaterial(scene, art, true);
    muteRoadMaterial(this.mutedRoadWallArt.material);
    this.roadWallMaterial = new MultiMaterial("road-walls", scene);
    this.roadWallMaterial.subMaterials = [
      this.concreteArt.material,
      this.mutedRoadWallArt.material,
    ];
    this.natureTemplates = new NaturePropTemplates(scene);
  }

  set(
    cx: number,
    cz: number,
    geometry: TerrainGeometry,
    water: WaterGeometry,
    terrainTexture?: ChunkTerrainTexture,
    deferNature = false,
  ): void {
    // Standalone scenes can supply geometry directly, without a mesh worker.
    terrainTexture ??= composeChunkTerrainTexture(
      this.art,
      geometry,
      cx,
      cz,
      this.seed,
    );
    const maskBytes = Math.ceil(GAME_CONSTANTS.grid.tilesPerChunkEdge ** 2 / 8);
    if (geometry.vegetationSuppression.length !== maskBytes) {
      throw new Error("Invalid vegetation suppression mask.");
    }
    const id = `${cx},${cz}`;
    this.removeLoadingCoverage(cx, cz);
    const existing = this.chunks.get(id);
    if (existing) {
      this.pendingNature.delete(id);
      this.applyGeometry(existing.ground, geometry);
      existing.texture.update(terrainTexture.pixels);
      this.applyWater(existing, water);
      this.applyWalls(existing, geometry.walls);
      this.applyRoads(existing, geometry.roads);
      this.applyWalls(existing, geometry.roads?.medianBarrier, "roadBarriers");
      this.applyRoads(existing, geometry.bridges?.surface, "bridgeSurface");
      this.applyWalls(
        existing,
        geometry.bridges?.surface.medianBarrier,
        "bridgeBarriers",
      );
      this.applyWalls(existing, geometry.bridges?.structure, "bridgeStructure");
      existing.surfaceHalo = geometry.surfaceHalo;
      existing.waterMask = water.waterMask;
      existing.vegetationSuppression = geometry.vegetationSuppression;
      this.applyTrees(existing, geometry, water.waterMask);
      return;
    }
    const ground = new Mesh(`chunk-${id}`, this.scene);
    this.groundMeshes.add(ground);
    this.applyGeometry(ground, geometry);
    const { material, texture } = createChunkTerrainMaterial(
      this.scene,
      `chunk-${id}`,
      terrainTexture,
      cx,
      cz,
      this.textureFilter,
      this.anisotropy,
    );
    ground.material = material;
    const half = GAME_CONSTANTS.grid.metersPerChunkEdge / 2;
    const border = MeshBuilder.CreateLines(
      `chunk-border-${id}`,
      {
        points: [
          new Vector3(-half, 0, -half),
          new Vector3(half, 0, -half),
          new Vector3(half, 0, half),
          new Vector3(-half, 0, half),
          new Vector3(-half, 0, -half),
        ],
      },
      this.scene,
    );
    border.color = Color3.FromHexString("#d9c46c");
    border.isPickable = false;
    border.setEnabled(this.bordersVisible);
    const chunk: RenderedChunk = {
      cx,
      cz,
      ground,
      water: undefined,
      walls: undefined,
      roads: undefined,
      roadBarriers: undefined,
      bridgeSurface: undefined,
      bridgeBarriers: undefined,
      bridgeStructure: undefined,
      nature: [],
      naturePlacements: [],
      natureBillboards: undefined,
      border,
      material,
      texture,
      surfaceHalo: geometry.surfaceHalo,
      waterMask: water.waterMask,
      vegetationSuppression: geometry.vegetationSuppression,
    };
    this.chunks.set(id, chunk);
    ground.receiveShadows = true;
    this.applyWater(chunk, water);
    this.applyWalls(chunk, geometry.walls);
    this.applyRoads(chunk, geometry.roads);
    this.applyWalls(chunk, geometry.roads?.medianBarrier, "roadBarriers");
    this.applyRoads(chunk, geometry.bridges?.surface, "bridgeSurface");
    this.applyWalls(
      chunk,
      geometry.bridges?.surface.medianBarrier,
      "bridgeBarriers",
    );
    this.applyWalls(chunk, geometry.bridges?.structure, "bridgeStructure");
    this.position(chunk);
    if (deferNature) {
      // Retain only surface inputs, not the complete worker response.
      this.pendingNature.set(
        id,
        this.buildNature(
          chunk,
          {
            positions: geometry.positions,
            surfaceHalo: geometry.surfaceHalo,
          },
          water.waterMask,
        ),
      );
    } else {
      this.applyTrees(chunk, geometry, water.waterMask);
    }
  }

  natureAt(
    cx: number,
    cz: number,
  ): readonly NatureBillboardInstance[] | undefined {
    return this.chunks.get(`${cx},${cz}`)?.naturePlacements;
  }

  get naturePending(): number {
    return this.pendingNature.size;
  }

  /** Finish at least one step per frame, even on a slow device. */
  updateNature(budgetMs: number): number {
    if (!this.pendingNature.size) return 0;
    const start = performance.now();
    let elapsed = 0;
    for (const [id, work] of this.pendingNature) {
      do {
        const { done } = work.next();
        elapsed = performance.now() - start;
        if (done) {
          this.pendingNature.delete(id);
          break;
        }
      } while (elapsed < budgetMs);
      if (elapsed >= budgetMs) break;
    }
    return elapsed;
  }

  remove(cx: number, cz: number): void {
    const id = `${cx},${cz}`;
    const chunk = this.chunks.get(id);
    if (!chunk) {
      throw new Error(`Chunk mesh not found: ${id}`);
    }
    this.pendingNature.delete(id);
    chunk.border.dispose();
    if (chunk.walls) this.shadows?.remove(chunk.walls);
    if (chunk.roadBarriers) this.shadows?.remove(chunk.roadBarriers);
    if (chunk.bridgeBarriers) this.shadows?.remove(chunk.bridgeBarriers);
    if (chunk.bridgeStructure) this.shadows?.remove(chunk.bridgeStructure);
    this.disposeNature(chunk);
    chunk.natureBillboards?.dispose();
    this.lotBillboards.delete(id);
    this.groundMeshes.delete(chunk.ground);
    chunk.ground.dispose();
    chunk.water?.dispose();
    chunk.walls?.dispose();
    chunk.roadBarriers?.dispose();
    chunk.bridgeBarriers?.dispose();
    chunk.bridgeStructure?.dispose();
    this.disposeRoads(chunk.roads);
    this.disposeRoads(chunk.bridgeSurface);
    chunk.material.dispose();
    chunk.texture.dispose();
    this.chunks.delete(id);
  }

  updateCamera(camera: CameraFootprint): void {
    if (
      this.mapTiles <= 0 ||
      !Number.isInteger(this.mapTiles) ||
      this.mapTiles % (GAME_CONSTANTS.grid.tilesPerChunkEdge * 2) !== 0
    ) {
      return;
    }
    const desired = new Set<string>();
    for (const zone of planChunks(camera, this.mapTiles, 0)) {
      if (!zone.visible) continue;
      const id = `${zone.cx},${zone.cz}`;
      desired.add(id);
      if (!this.chunks.has(id) && !this.loadingCoverage.has(id)) {
        const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
        const mesh = MeshBuilder.CreateGround(
          `chunk-loading-${id}`,
          { width: size, height: size },
          this.scene,
        );
        const material = new StandardMaterial(
          `chunk-loading-material-${id}`,
          this.scene,
        );
        material.disableLighting = true;
        material.diffuseColor.set(0.32, 0.36, 0.42);
        material.emissiveColor.set(0.32, 0.36, 0.42);
        material.backFaceCulling = false;
        material.alpha = 0.9;
        mesh.material = material;
        mesh.isPickable = false;
        mesh.position.set(
          (zone.cx + 0.5) * size - this.originX,
          0.25,
          (zone.cz + 0.5) * size - this.originZ,
        );
        this.loadingCoverage.set(id, mesh);
      }
    }
    for (const [id, mesh] of this.loadingCoverage) {
      if (desired.has(id) && !this.chunks.has(id)) continue;
      mesh.material?.dispose();
      mesh.dispose();
      this.loadingCoverage.delete(id);
    }
  }

  clearLoadingCoverage(): void {
    for (const mesh of this.loadingCoverage.values()) {
      mesh.material?.dispose();
      mesh.dispose();
    }
    this.loadingCoverage.clear();
  }

  private removeLoadingCoverage(cx: number, cz: number): void {
    const id = `${cx},${cz}`;
    const mesh = this.loadingCoverage.get(id);
    if (!mesh) return;
    mesh.material?.dispose();
    mesh.dispose();
    this.loadingCoverage.delete(id);
  }

  setOrigin(x: number, z: number): void {
    this.originX = x;
    this.originZ = z;
    for (const chunk of this.chunks.values()) {
      this.position(chunk);
    }
    for (const [id, mesh] of this.loadingCoverage) {
      const separator = id.indexOf(",");
      const cx = Number(id.slice(0, separator));
      const cz = Number(id.slice(separator + 1));
      const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
      mesh.position.set((cx + 0.5) * size - x, 0.25, (cz + 0.5) * size - z);
    }
  }

  setLotBillboards(
    key: string,
    billboards: readonly NatureBillboardInstance[],
  ): void {
    if (billboards.length) this.lotBillboards.set(key, billboards);
    else if (!this.lotBillboards.delete(key)) return;
    const chunk = this.chunks.get(key);
    if (chunk && !this.pendingNature.has(key)) this.rebuildBillboards(chunk);
  }

  setSelectedRoadLevel(level: number): void {
    if (
      !Number.isInteger(level) ||
      level < 0 ||
      level > GAME_CONSTANTS.roads.roadMaxLevel
    ) {
      throw new RangeError(`Unsupported selected road level: ${level}.`);
    }
    if (level === this.selectedRoadLevel) return;
    this.selectedRoadLevel = level;
    for (const chunk of this.chunks.values()) {
      for (const roads of [chunk.roads, chunk.bridgeSurface]) {
        if (roads)
          setRoadLevelMaterialIndices(
            roads.mesh.subMeshes,
            roads.levelGroups,
            level,
          );
      }
      for (const mesh of [
        chunk.roadBarriers,
        chunk.bridgeBarriers,
        chunk.bridgeStructure,
      ]) {
        if (!mesh) continue;
        const groups = this.roadWallGroups.get(mesh);
        if (!groups) throw new Error("Road structure has no level groups.");
        setRoadLevelMaterialIndices(mesh.subMeshes, groups, level);
      }
    }
  }

  setBordersVisible(visible: boolean): void {
    this.bordersVisible = visible;
    for (const chunk of this.chunks.values()) {
      chunk.border.setEnabled(visible);
    }
  }

  setTextureFilter(filter: "pixel" | "smooth", anisotropy: number): void {
    this.textureFilter = filter;
    this.anisotropy = anisotropy;
    for (const art of [this.wallArt, this.mutedRoadWallArt]) {
      art.texture.updateSamplingMode(
        filter === "pixel"
          ? Texture.NEAREST_LINEAR_MIPLINEAR
          : Texture.TRILINEAR_SAMPLINGMODE,
      );
      art.texture.anisotropicFilteringLevel =
        filter === "smooth"
          ? anisotropy
          : GAME_CONSTANTS.graphics.defaultAnisotropyLevel;
    }
    for (const chunk of this.chunks.values()) {
      for (const roads of [chunk.roads, chunk.bridgeSurface]) {
        if (!roads) continue;
        for (const texture of roads.textures) {
          texture.updateSamplingMode(
            filter === "pixel"
              ? Texture.NEAREST_LINEAR_MIPLINEAR
              : Texture.TRILINEAR_SAMPLINGMODE,
          );
          texture.anisotropicFilteringLevel =
            filter === "smooth"
              ? anisotropy
              : GAME_CONSTANTS.graphics.defaultAnisotropyLevel;
        }
      }
      chunk.texture.updateSamplingMode(
        filter === "pixel"
          ? Texture.NEAREST_LINEAR_MIPLINEAR
          : Texture.TRILINEAR_SAMPLINGMODE,
      );
      chunk.texture.anisotropicFilteringLevel =
        filter === "smooth"
          ? anisotropy
          : GAME_CONSTANTS.graphics.defaultAnisotropyLevel;
    }
  }

  /** Decoration LOD state and chunk count, for performance diagnostics. */
  get diagnostics(): {
    chunks: number;
    decorationLod: DecorationLod;
    cullBand: number;
    groundCoverHidden: boolean;
  } {
    return {
      chunks: this.chunks.size,
      decorationLod: this.natureLod,
      cullBand: this.natureCullBand,
      groundCoverHidden: this.groundCoverHidden,
    };
  }

  setWaterTime(milliseconds: number): void {
    this.waterArt.setTime(milliseconds / GAME_CONSTANTS.water.cycleIntervalMs);
  }

  setTreeLodViewHeight(
    viewHeight: number,
    viewportHeight: number,
    lodViewHeightMeters: number = GAME_CONSTANTS.vegetation.lodViewHeightMeters,
  ): void {
    if (
      !Number.isFinite(viewHeight) ||
      viewHeight <= 0 ||
      !Number.isFinite(viewportHeight) ||
      viewportHeight <= 0 ||
      !Number.isFinite(lodViewHeightMeters) ||
      lodViewHeightMeters <= 0
    ) {
      throw new RangeError("Tree LOD view height must be finite and positive.");
    }
    const { lodHysteresisFraction, groundCoverHideViewHeightMeters } =
      GAME_CONSTANTS.vegetation;
    const lod = decorationLod(viewHeight, this.natureLod, lodViewHeightMeters);
    const cullBand = decorationCullBand(
      viewHeight,
      viewportHeight,
      this.natureCullBand,
    );
    const groundHidden =
      viewHeight >=
      groundCoverHideViewHeightMeters *
        (this.groundCoverHidden ? 1 - lodHysteresisFraction : 1);
    if (
      lod === this.natureLod &&
      groundHidden === this.groundCoverHidden &&
      cullBand === this.natureCullBand
    )
      return;
    this.natureLod = lod;
    this.groundCoverHidden = groundHidden;
    this.natureCullBand = cullBand;
    this.refreshNature();
  }

  /** White world of information layers: trees become silhouettes, decor hides. */
  setInfoWhite(enabled: boolean): void {
    if (enabled === this.infoWhite) return;
    this.infoWhite = enabled;
    this.refreshNature();
  }

  private refreshNature(): void {
    for (const chunk of this.chunks.values()) {
      for (const entry of chunk.nature)
        entry.mesh.setEnabled(this.natureEnabled(entry));
      this.updateBillboards(chunk);
    }
  }

  setTreeDensityPercent(percent: number): void {
    this.validateTreeDensity(percent);
    if (percent === this.treeDensityPercent) return;
    this.treeDensityPercent = percent;
    this.pendingNature.clear();
    for (const chunk of this.chunks.values()) {
      const positions = chunk.ground.getVerticesData(VertexBuffer.PositionKind);
      if (!(positions instanceof Float32Array)) {
        throw new Error(
          `Terrain positions are unavailable for ${chunk.cx},${chunk.cz}.`,
        );
      }
      this.applyTrees(
        chunk,
        { positions, surfaceHalo: chunk.surfaceHalo },
        chunk.waterMask,
      );
    }
  }

  dispose(): void {
    this.clearLoadingCoverage();
    for (const { cx, cz } of [...this.chunks.values()]) {
      this.remove(cx, cz);
    }
    this.lotBillboards.clear();
    this.waterArt.material.dispose();
    this.waterArt.texture.dispose();
    this.roadWallMaterial.dispose();
    this.mutedRoadWallArt.material.dispose();
    this.mutedRoadWallArt.texture.dispose();
    this.concreteArt.material.dispose();
    this.concreteArt.texture.dispose();
    this.wallArt.material.dispose();
    this.wallArt.texture.dispose();
    this.natureTemplates.dispose();
  }

  isGround(mesh: AbstractMesh): boolean {
    return this.groundMeshes.has(mesh);
  }

  isRoad(mesh: AbstractMesh): boolean {
    return this.roadProfiles.has(mesh);
  }

  roadProfile(mesh: AbstractMesh, faceId: number): RoadProfileId | undefined {
    return this.roadProfiles.get(mesh)?.[faceId];
  }

  /** Highest road level (0…5) of the picked road or bridge triangle. */
  roadLevel(mesh: AbstractMesh, faceId: number): number | undefined {
    const index = faceId * 3;
    const group = this.roadLevelGroups
      .get(mesh)
      ?.find(
        (entry) =>
          index >= entry.indexStart &&
          index < entry.indexStart + entry.indexCount,
      );
    return group ? Math.floor(Math.log2(group.levelMask)) : undefined;
  }

  isWater(tx: number, tz: number): boolean | undefined {
    const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const cx = Math.floor(tx / side);
    const cz = Math.floor(tz / side);
    const chunk = this.chunks.get(`${cx},${cz}`);
    if (!chunk) return undefined;
    const localX = tx - cx * side;
    const localZ = tz - cz * side;
    const index = localZ * side + localX;
    return (chunk.waterMask[Math.floor(index / 8)] & (1 << (index % 8))) !== 0;
  }

  tileOutline(tx: number, tz: number): Vector3[] | undefined {
    const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const cx = Math.floor(tx / side);
    const cz = Math.floor(tz / side);
    const chunk = this.chunks.get(`${cx},${cz}`);
    const positions = chunk?.ground.getVerticesData(VertexBuffer.PositionKind);
    if (!chunk || !positions) return undefined;
    const x = tx - cx * side;
    const z = tz - cz * side;
    const start = (z * side + x) * GAME_CONSTANTS.terrain.cornersPerTile * 3;
    const points: Vector3[] = [];
    for (
      let corner = 0;
      corner < GAME_CONSTANTS.terrain.cornersPerTile;
      corner++
    ) {
      const offset = start + corner * 3;
      points.push(
        new Vector3(
          positions[offset] + chunk.ground.position.x,
          positions[offset + 1] + GAME_CONSTANTS.water.surfaceOffsetMeters * 2,
          positions[offset + 2] + chunk.ground.position.z,
        ),
      );
    }
    points.push(points[0].clone());
    return points;
  }

  private position(chunk: RenderedChunk): void {
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    const x = chunk.cx * size - this.originX;
    const z = chunk.cz * size - this.originZ;
    chunk.ground.position.set(x, 0, z);
    chunk.water?.position.set(x, 0, z);
    chunk.walls?.position.set(x, 0, z);
    chunk.roadBarriers?.position.set(x, 0, z);
    chunk.roads?.mesh.position.set(x, 0, z);
    chunk.bridgeSurface?.mesh.position.set(x, 0, z);
    chunk.bridgeBarriers?.position.set(x, 0, z);
    chunk.bridgeStructure?.position.set(x, 0, z);
    for (const { mesh } of chunk.nature) mesh.position.set(x, 0, z);
    chunk.natureBillboards?.mesh.position.set(x, 0, z);
    chunk.border.position.set(x + size / 2, 0, z + size / 2);
  }

  private disposeNature(chunk: RenderedChunk): void {
    for (const { mesh } of chunk.nature) mesh.dispose();
    chunk.nature = [];
  }

  private updateBillboards(chunk: RenderedChunk): void {
    chunk.natureBillboards?.setVisibility(
      this.infoWhite || this.natureLod === 2,
      this.natureCullBand,
      this.infoWhite || this.groundCoverHidden,
    );
  }

  private natureEnabled({ lod, groundCover, sizeBand }: NatureMesh): boolean {
    return (
      !this.infoWhite &&
      lod === this.natureLod &&
      !(groundCover && this.groundCoverHidden) &&
      sizeBand > this.natureCullBand
    );
  }

  private applyTrees(
    chunk: RenderedChunk,
    geometry: Pick<TerrainGeometry, "positions" | "surfaceHalo">,
    waterMask: Uint8Array,
  ): void {
    const work = this.buildNature(chunk, geometry, waterMask);
    while (!work.next().done) {
      // Direct fixtures and edits publish all changes synchronously.
    }
  }

  private *buildNature(
    chunk: RenderedChunk,
    geometry: Pick<TerrainGeometry, "positions" | "surfaceHalo">,
    waterMask: Uint8Array,
  ): Generator<void> {
    this.disposeNature(chunk);
    const placements = generateNaturePlacements(
      this.seed,
      chunk.cx,
      chunk.cz,
      geometry.positions,
      waterMask,
      geometry.surfaceHalo,
      this.treeDensityPercent,
    ).filter((tree) => {
      const tileX = Math.floor(tree.x / GAME_CONSTANTS.grid.metersPerTile);
      const tileZ = Math.floor(tree.z / GAME_CONSTANTS.grid.metersPerTile);
      const tile = tileZ * GAME_CONSTANTS.grid.tilesPerChunkEdge + tileX;
      if (
        (chunk.vegetationSuppression[Math.floor(tile / 8)] &
          (1 << (tile % 8))) !==
        0
      )
        return false;
      if (!chunk.roads) return true;
      const pixelsPerMeter = GAME_CONSTANTS.grid.pixelsPerMeter;
      const width =
        GAME_CONSTANTS.grid.tilesPerChunkEdge *
        GAME_CONSTANTS.grid.texturePixelsPerTile;
      const x = Math.floor(tree.x * pixelsPerMeter);
      const z = Math.floor(tree.z * pixelsPerMeter);
      // Слои атласа (M5-14): дерево убирается, если покрыт любой слой.
      const { textureIndices } = chunk.roads;
      for (let start = 0; start < textureIndices.length; start += width ** 2) {
        const index = textureIndices[start + z * width + x];
        if (
          index !== GAME_CONSTANTS.roads.meshEmptyPaletteIndex &&
          index !== GAME_CONSTANTS.roads.meshTransparentTextureIndex
        )
          return false;
      }
      return true;
    });
    const groups = new Map<string, typeof placements>();
    for (const placement of placements) {
      const group = groups.get(placement.prop);
      if (group) group.push(placement);
      else groups.set(placement.prop, [placement]);
    }
    const billboards: NatureBillboardInstance[] = [];
    for (const prop of [...groups.keys()].sort()) {
      yield;
      const group = groups.get(prop) ?? [];
      const matrices = new Float32Array(group.length * 16);
      const colors = new Float32Array(group.length * 4);
      const category = propCatalogEntry(prop)?.category;
      const groundCover = category === "grass" || category === "flower";
      const templates = this.natureTemplates.get(prop);
      let maxScale = 0;
      group.forEach((placement, index) => {
        maxScale = Math.max(maxScale, placement.scale);
        Matrix.Compose(
          new Vector3(placement.scale, placement.scale, placement.scale),
          Quaternion.RotationAxis(Vector3.Up(), placement.rotation),
          new Vector3(placement.x, placement.y, placement.z),
        ).copyToArray(matrices, index * 16);
        colors.set([...placement.tint, 1], index * 4);
        billboards.push({
          ...placement,
          groundCover,
          sizeBand: decorationSizeBand(templates[0], placement.scale),
        });
      });
      const kind = prop.slice(prop.lastIndexOf("/") + 1);
      const sizeBand = decorationSizeBand(templates[0], maxScale);
      for (const lod of [0, 1] as const) {
        const template = templates[lod];
        const mesh = template.clone(
          `nature-${lod === 0 ? "" : "lod-"}${kind}-${chunk.cx},${chunk.cz}`,
        );
        if (!mesh) throw new Error("Unable to create a chunk nature mesh.");
        const entry: NatureMesh = {
          mesh,
          lod,
          groundCover,
          sizeBand,
        };
        mesh.makeGeometryUnique();
        mesh.setEnabled(this.natureEnabled(entry));
        mesh.isVisible = true;
        mesh.isPickable = false;
        mesh.material = template.material;
        mesh.thinInstanceSetBuffer("matrix", matrices, 16, true);
        mesh.thinInstanceSetBuffer("color", colors, 4, true);
        mesh.thinInstanceRefreshBoundingInfo(true);
        mesh.position.copyFrom(chunk.ground.position);
        chunk.nature.push(entry);
      }
    }
    if (billboards.length) yield;
    chunk.naturePlacements = billboards;
    this.position(chunk);
    this.rebuildBillboards(chunk);
  }

  private rebuildBillboards(chunk: RenderedChunk): void {
    const key = `${chunk.cx},${chunk.cz}`;
    const instances = [
      ...chunk.naturePlacements,
      ...(this.lotBillboards.get(key) ?? []),
    ];
    chunk.natureBillboards?.dispose();
    chunk.natureBillboards = undefined;
    if (instances.length === 0) return;
    chunk.natureBillboards = new NatureBillboardBatch(
      `nature-billboards-${key}`,
      this.scene,
      this.natureTemplates.billboards(),
      instances,
    );
    chunk.natureBillboards.mesh.position.copyFrom(chunk.ground.position);
    this.updateBillboards(chunk);
    const { material } = chunk.natureBillboards.mesh;
    if (material instanceof StandardMaterial) {
      prewarmForInfoWhite(material, chunk.natureBillboards.mesh);
    }
  }

  private validateTreeDensity(percent: number): void {
    if (
      !Number.isInteger(percent) ||
      percent < GAME_CONSTANTS.vegetation.densityMinPercent ||
      percent > GAME_CONSTANTS.vegetation.densityMaxPercent
    ) {
      throw new RangeError("Tree density is outside its configured range.");
    }
  }

  private applyGeometry(mesh: Mesh, geometry: TerrainGeometry): void {
    const data = new VertexData();
    data.positions = geometry.positions;
    data.normals = geometry.normals;
    data.uvs = geometry.uvs;
    data.indices = geometry.indices;
    data.applyToMesh(mesh);
  }

  private disposeRoads(roads: RenderedRoads | undefined): void {
    if (!roads) return;
    this.shadows?.remove(roads.mesh);
    roads.mesh.dispose();
    roads.material.dispose();
    for (const material of roads.materials) material.dispose();
    for (const texture of roads.textures) texture.dispose();
  }

  private setRoadSubMeshes(
    mesh: Mesh,
    groups: readonly RoadLevelGroup[],
  ): void {
    mesh.releaseSubMeshes();
    for (const group of groups) {
      new SubMesh(
        0,
        group.verticesStart,
        group.verticesCount,
        group.indexStart,
        group.indexCount,
        mesh,
      );
    }
    setRoadLevelMaterialIndices(mesh.subMeshes, groups, this.selectedRoadLevel);
  }

  private applyRoads(
    chunk: RenderedChunk,
    geometry: RoadGeometry | undefined,
    layer: "roads" | "bridgeSurface" = "roads",
  ): void {
    this.disposeRoads(chunk[layer]);
    chunk[layer] = undefined;
    if (!geometry || geometry.indices.length === 0) return;
    const name = `${layer}-${chunk.cx},${chunk.cz}`;
    const mesh = new Mesh(name, this.scene);
    const data = new VertexData();
    data.positions = geometry.positions;
    data.normals = geometry.normals;
    data.uvs = geometry.uvs;
    data.indices = geometry.indices;
    data.applyToMesh(mesh);
    const art = createRoadMaterial(
      this.scene,
      name,
      geometry,
      this.art,
      this.textureFilter,
      this.anisotropy,
      chunk.cx,
      chunk.cz,
    );
    const material = new MultiMaterial(name, this.scene);
    material.subMaterials = [art.material, art.mutedMaterial];
    mesh.material = material;
    this.setRoadSubMeshes(mesh, geometry.levelGroups);
    mesh.isPickable = true;
    this.roadProfiles.set(mesh, geometry.faceProfiles);
    this.roadLevelGroups.set(mesh, geometry.levelGroups);
    chunk[layer] = {
      mesh,
      material,
      materials: [art.material, art.mutedMaterial],
      textures: [art.texture],
      textureIndices: geometry.textureIndices,
      levelGroups: geometry.levelGroups,
    };
    this.shadows?.add(mesh);
    this.position(chunk);
  }

  private applyWater(chunk: RenderedChunk, geometry: WaterGeometry): void {
    if (geometry.indices.length === 0) {
      chunk.water?.dispose();
      chunk.water = undefined;
      return;
    }
    const mesh =
      chunk.water ?? new Mesh(`water-${chunk.cx},${chunk.cz}`, this.scene);
    chunk.water = mesh;
    const data = new VertexData();
    data.positions = geometry.positions;
    data.uvs = geometry.uvs;
    data.colors = geometry.colors;
    data.indices = geometry.indices;
    data.applyToMesh(mesh);
    mesh.material = this.waterArt.material;
    mesh.receiveShadows = true;
    mesh.isPickable = false;
    const padding =
      GAME_CONSTANTS.water.sprayRisePixels * GAME_CONSTANTS.grid.metersPerPixel;
    const box = mesh.getBoundingInfo().boundingBox;
    mesh.setBoundingInfo(
      new BoundingInfo(
        box.minimum.subtract(new Vector3(padding, padding, padding)),
        box.maximum.add(new Vector3(padding, padding, padding)),
      ),
    );
    this.position(chunk);
  }

  private applyWalls(
    chunk: RenderedChunk,
    geometry: WallGeometry | RoadWallGeometry | undefined,
    layer:
      "walls" | "roadBarriers" | "bridgeBarriers" | "bridgeStructure" = "walls",
  ): void {
    if (!geometry || geometry.indices.length === 0) {
      if (chunk[layer]) this.shadows?.remove(chunk[layer]);
      chunk[layer]?.dispose();
      chunk[layer] = undefined;
      return;
    }
    const mesh =
      chunk[layer] ?? new Mesh(`${layer}-${chunk.cx},${chunk.cz}`, this.scene);
    if (!chunk[layer]) this.shadows?.add(mesh);
    chunk[layer] = mesh;
    const data = new VertexData();
    data.positions = geometry.positions;
    data.normals = geometry.normals;
    data.uvs = geometry.uvs;
    data.colors = geometry.colors;
    data.indices = geometry.indices;
    data.applyToMesh(mesh);
    mesh.useVertexColors = true;
    if (layer === "walls") {
      mesh.material = this.wallArt.material;
    } else {
      if (!("levelGroups" in geometry))
        throw new Error("Road structure has no level groups.");
      mesh.material = this.roadWallMaterial;
      this.roadWallGroups.set(mesh, geometry.levelGroups);
      this.setRoadSubMeshes(mesh, geometry.levelGroups);
    }
    mesh.isPickable = false;
    this.position(chunk);
  }
}
