import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  createChunkTerrainMaterial,
  type TerrainArt,
} from "../render/terrain-material";
import type { TerrainGeometry } from "./terrain-geometry";

interface RenderedChunk {
  cx: number;
  cz: number;
  ground: Mesh;
  border: LinesMesh;
  material: StandardMaterial;
  texture: RawTexture;
}

export class ChunkMeshSet {
  private readonly chunks = new Map<string, RenderedChunk>();
  private originX = 0;
  private originZ = 0;
  private bordersVisible = true;
  private textureFilter: "pixel" | "smooth" = "pixel";
  private anisotropy: number = GAME_CONSTANTS.graphics.defaultAnisotropyLevel;

  constructor(
    private readonly scene: Scene,
    template: Mesh,
    private readonly art: TerrainArt,
  ) {
    template.setEnabled(false);
  }

  set(cx: number, cz: number, geometry: TerrainGeometry): void {
    const id = `${cx},${cz}`;
    const existing = this.chunks.get(id);
    if (existing) {
      this.applyGeometry(existing.ground, geometry);
      this.replaceTerrainMaterial(existing, geometry);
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
    const chunk = { cx, cz, ground, border, material, texture };
    this.chunks.set(id, chunk);
    this.position(chunk);
  }

  remove(cx: number, cz: number): void {
    const id = `${cx},${cz}`;
    const chunk = this.chunks.get(id);
    if (!chunk) {
      throw new Error(`Chunk mesh not found: ${id}`);
    }
    chunk.border.dispose();
    chunk.ground.dispose();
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

  isGround(mesh: AbstractMesh): boolean {
    for (const chunk of this.chunks.values()) {
      if (chunk.ground === mesh) {
        return true;
      }
    }
    return false;
  }

  private position(chunk: RenderedChunk): void {
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    const x = chunk.cx * size - this.originX;
    const z = chunk.cz * size - this.originZ;
    chunk.ground.position.set(x, 0, z);
    chunk.border.position.set(x + size / 2, 0, z + size / 2);
  }

  private applyGeometry(mesh: Mesh, geometry: TerrainGeometry): void {
    const data = new VertexData();
    data.positions = geometry.positions;
    data.normals = geometry.normals;
    data.uvs = geometry.uvs;
    data.indices = geometry.indices;
    data.applyToMesh(mesh);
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
    );
    chunk.ground.material = material;
    chunk.material.dispose();
    chunk.texture.dispose();
    chunk.material = material;
    chunk.texture = texture;
  }
}
