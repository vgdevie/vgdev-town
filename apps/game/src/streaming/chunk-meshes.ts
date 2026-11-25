import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { TerrainGeometry } from "./terrain-geometry";

interface RenderedChunk {
  cx: number;
  cz: number;
  ground: Mesh;
  border: LinesMesh;
}

export class ChunkMeshSet {
  private readonly chunks = new Map<string, RenderedChunk>();
  private originX = 0;
  private originZ = 0;
  private bordersVisible = true;

  constructor(
    private readonly scene: Scene,
    private readonly template: Mesh,
  ) {
    template.setEnabled(false);
  }

  set(cx: number, cz: number, geometry: TerrainGeometry): void {
    const id = `${cx},${cz}`;
    const existing = this.chunks.get(id);
    if (existing) {
      this.applyGeometry(existing.ground, geometry);
      return;
    }
    const ground = new Mesh(`chunk-${id}`, this.scene);
    ground.material = this.template.material;
    this.applyGeometry(ground, geometry);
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
    const chunk = { cx, cz, ground, border };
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
}
