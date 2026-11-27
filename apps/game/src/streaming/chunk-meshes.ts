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
import type { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { GAME_CONSTANTS, type WorldBounds } from "@vgdev/shared";
import {
  createChunkTerrainMaterial,
  createWallMaterial,
  type TerrainArt,
} from "../render/terrain-material";
import type { TerrainGeometry } from "./terrain-geometry";
import { createWaterMaterial } from "../render/water-material";
import { createTreeTemplate, generateTreePlacements } from "./vegetation";
import type { WaterGeometry } from "./water-geometry";
import type { WallGeometry } from "./wall-geometry";
import type { ShadowCasters } from "../render/terrain-shadows";

interface RenderedChunk {
  cx: number;
  cz: number;
  ground: Mesh;
  water: Mesh | undefined;
  walls: Mesh | undefined;
  trees: Mesh | undefined;
  border: LinesMesh;
  material: StandardMaterial;
  texture: RawTexture;
  surfaceHalo: Uint8Array;
  waterMask: Uint8Array;
}

export class ChunkMeshSet {
  private readonly chunks = new Map<string, RenderedChunk>();
  private originX = 0;
  private originZ = 0;
  private bordersVisible = true;
  private textureFilter: "pixel" | "smooth" = "pixel";
  private anisotropy: number = GAME_CONSTANTS.graphics.defaultAnisotropyLevel;
  private readonly waterArt: ReturnType<typeof createWaterMaterial>;
  private readonly wallArt: ReturnType<typeof createWallMaterial>;
  private readonly treeTemplate: Mesh;
  private treeDensityPercent: number;

  constructor(
    private readonly scene: Scene,
    template: Mesh,
    private readonly art: TerrainArt,
    private readonly shadows?: ShadowCasters,
    private readonly seed: bigint = 0n,
    treeDensityPercent: number = GAME_CONSTANTS.vegetation
      .defaultDensityPercent,
  ) {
    this.validateTreeDensity(treeDensityPercent);
    this.treeDensityPercent = treeDensityPercent;
    template.setEnabled(false);
    this.waterArt = createWaterMaterial(scene, art);
    this.wallArt = createWallMaterial(scene, art);
    this.treeTemplate = createTreeTemplate(scene);
  }

  set(
    cx: number,
    cz: number,
    geometry: TerrainGeometry,
    water: WaterGeometry,
  ): void {
    const id = `${cx},${cz}`;
    const existing = this.chunks.get(id);
    if (existing) {
      this.applyGeometry(existing.ground, geometry);
      this.replaceTerrainMaterial(existing, geometry);
      this.applyWater(existing, water);
      this.applyWalls(existing, geometry.walls);
      existing.surfaceHalo = geometry.surfaceHalo;
      existing.waterMask = water.waterMask;
      this.applyTrees(existing, geometry, water.waterMask);
      return;
    }
    const ground = new Mesh(`chunk-${id}`, this.scene);
    this.applyGeometry(ground, geometry);
    const { material, texture } = createChunkTerrainMaterial(
      this.scene,
      `chunk-${id}`,
      this.art,
      geometry,
      cx,
      cz,
      this.textureFilter,
      this.anisotropy,
      this.seed,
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
      trees: undefined,
      border,
      material,
      texture,
      surfaceHalo: geometry.surfaceHalo,
      waterMask: water.waterMask,
    };
    this.chunks.set(id, chunk);
    this.shadows?.add(ground);
    this.applyWater(chunk, water);
    this.applyWalls(chunk, geometry.walls);
    this.applyTrees(chunk, geometry, water.waterMask);
    this.position(chunk);
  }

  remove(cx: number, cz: number): void {
    const id = `${cx},${cz}`;
    const chunk = this.chunks.get(id);
    if (!chunk) {
      throw new Error(`Chunk mesh not found: ${id}`);
    }
    chunk.border.dispose();
    this.shadows?.remove(chunk.ground);
    if (chunk.walls) this.shadows?.remove(chunk.walls);
    chunk.trees?.dispose();
    chunk.ground.dispose();
    chunk.water?.dispose();
    chunk.walls?.dispose();
    chunk.material.dispose();
    chunk.texture.dispose();
    this.chunks.delete(id);
  }

  setOrigin(x: number, z: number): void {
    this.originX = x;
    this.originZ = z;
    for (const chunk of this.chunks.values()) {
      this.position(chunk);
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
    this.wallArt.texture.updateSamplingMode(
      filter === "pixel"
        ? Texture.NEAREST_LINEAR_MIPLINEAR
        : Texture.TRILINEAR_SAMPLINGMODE,
    );
    this.wallArt.texture.anisotropicFilteringLevel =
      filter === "smooth"
        ? anisotropy
        : GAME_CONSTANTS.graphics.defaultAnisotropyLevel;
    for (const chunk of this.chunks.values()) {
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

  setWaterTime(milliseconds: number): void {
    this.waterArt.material.setFloat(
      "waterTime",
      milliseconds / GAME_CONSTANTS.water.cycleIntervalMs,
    );
  }

  setTreeDensityPercent(percent: number): void {
    this.validateTreeDensity(percent);
    if (percent === this.treeDensityPercent) return;
    this.treeDensityPercent = percent;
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
    for (const { cx, cz } of [...this.chunks.values()]) {
      this.remove(cx, cz);
    }
    this.waterArt.material.dispose();
    this.waterArt.texture.dispose();
    this.wallArt.material.dispose();
    this.wallArt.texture.dispose();
    this.treeTemplate.dispose(false, true);
  }

  isGround(mesh: AbstractMesh): boolean {
    for (const chunk of this.chunks.values()) {
      if (chunk.ground === mesh) {
        return true;
      }
    }
    return false;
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

  drawMiniMap(context: CanvasRenderingContext2D, bounds: WorldBounds): void {
    const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const width = bounds.maxX - bounds.minX + 1;
    const height = bounds.maxZ - bounds.minZ + 1;
    if (context.canvas.width !== width || context.canvas.height !== height) {
      throw new Error("Mini-map canvas dimensions do not match world bounds.");
    }
    for (const chunk of this.chunks.values()) {
      const positions = chunk.ground.getVerticesData(VertexBuffer.PositionKind);
      if (!(positions instanceof Float32Array)) {
        throw new Error(
          `Terrain positions are unavailable for ${chunk.cx},${chunk.cz}.`,
        );
      }
      for (let z = 0; z < side; z++) {
        const tz = chunk.cz * side + z;
        if (tz < bounds.minZ || tz > bounds.maxZ) continue;
        for (let x = 0; x < side; x++) {
          const tx = chunk.cx * side + x;
          if (tx < bounds.minX || tx > bounds.maxX) continue;
          const tileIndex = z * side + x;
          const bit =
            (chunk.waterMask[tileIndex >>> 3] >>> (tileIndex % 8)) & 1;
          if (bit) {
            context.fillStyle = "#397f9c";
          } else {
            const firstVertex =
              tileIndex * GAME_CONSTANTS.terrain.cornersPerTile * 3;
            const elevationMeters =
              (positions[firstVertex + 1] +
                positions[firstVertex + 4] +
                positions[firstVertex + 7] +
                positions[firstVertex + 10]) /
              GAME_CONSTANTS.terrain.cornersPerTile;
            const relief =
              1 -
              Math.exp(
                -Math.max(0, elevationMeters) /
                  GAME_CONSTANTS.grid.metersPerTile,
              );
            const red = Math.round(65 + 105 * relief);
            const green = Math.round(104 + 58 * relief);
            const blue = Math.round(67 + 28 * relief);
            context.fillStyle = `rgb(${red} ${green} ${blue})`;
          }
          context.fillRect(tx - bounds.minX, bounds.maxZ - tz, 1, 1);
        }
      }
    }
  }

  private position(chunk: RenderedChunk): void {
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    const x = chunk.cx * size - this.originX;
    const z = chunk.cz * size - this.originZ;
    chunk.ground.position.set(x, 0, z);
    chunk.water?.position.set(x, 0, z);
    chunk.walls?.position.set(x, 0, z);
    chunk.trees?.position.set(x, 0, z);
    chunk.border.position.set(x + size / 2, 0, z + size / 2);
  }

  private applyTrees(
    chunk: RenderedChunk,
    geometry: Pick<TerrainGeometry, "positions" | "surfaceHalo">,
    waterMask: Uint8Array,
  ): void {
    chunk.trees?.dispose();
    chunk.trees = undefined;
    const placements = generateTreePlacements(
      this.seed,
      chunk.cx,
      chunk.cz,
      geometry.positions,
      waterMask,
      geometry.surfaceHalo,
      this.treeDensityPercent,
    );
    if (placements.length === 0) return;

    const matrices = new Float32Array(placements.length * 16);
    const colors = new Float32Array(placements.length * 4);
    placements.forEach((placement, index) => {
      Matrix.Compose(
        new Vector3(placement.scale, placement.scale, placement.scale),
        Quaternion.RotationAxis(Vector3.Up(), placement.rotation),
        new Vector3(placement.x, placement.y, placement.z),
      ).copyToArray(matrices, index * 16);
      colors.set([...placement.tint, 1], index * 4);
    });

    const trees = this.treeTemplate.clone(`trees-${chunk.cx},${chunk.cz}`);
    if (!trees) throw new Error("Unable to create a chunk tree mesh.");
    trees.makeGeometryUnique();
    trees.setEnabled(true);
    trees.isVisible = true;
    trees.isPickable = false;
    trees.material = this.treeTemplate.material;
    trees.thinInstanceSetBuffer("matrix", matrices, 16, true);
    trees.thinInstanceSetBuffer("color", colors, 4, true);
    trees.thinInstanceRefreshBoundingInfo(true);
    chunk.trees = trees;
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

  private applyWalls(chunk: RenderedChunk, geometry: WallGeometry): void {
    if (geometry.indices.length === 0) {
      if (chunk.walls) this.shadows?.remove(chunk.walls);
      chunk.walls?.dispose();
      chunk.walls = undefined;
      return;
    }
    const mesh =
      chunk.walls ?? new Mesh(`walls-${chunk.cx},${chunk.cz}`, this.scene);
    if (!chunk.walls) this.shadows?.add(mesh);
    chunk.walls = mesh;
    const data = new VertexData();
    data.positions = geometry.positions;
    data.normals = geometry.normals;
    data.uvs = geometry.uvs;
    data.indices = geometry.indices;
    data.applyToMesh(mesh);
    mesh.material = this.wallArt.material;
    mesh.isPickable = false;
    this.position(chunk);
  }

  private replaceTerrainMaterial(
    chunk: RenderedChunk,
    geometry: TerrainGeometry,
  ): void {
    const { material, texture } = createChunkTerrainMaterial(
      this.scene,
      `chunk-${chunk.cx},${chunk.cz}`,
      this.art,
      geometry,
      chunk.cx,
      chunk.cz,
      this.textureFilter,
      this.anisotropy,
      this.seed,
    );
    chunk.ground.material = material;
    chunk.material.dispose();
    chunk.texture.dispose();
    chunk.material = material;
    chunk.texture = texture;
  }
}
