import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  BILLBOARD_CORNER_KIND,
  bakePropSilhouette,
  createBillboardMaterial,
  silhouetteCorners,
  silhouetteRadius,
} from "./prop-billboard";

interface AtlasFrame {
  corners: readonly [number, number][];
  uvs: readonly number[];
  radius: number;
}

/**
 * All far nature silhouettes in one texture, so a chunk needs one material.
 * Each cell is twice the silhouette size: the triangle overhang stays inside
 * the cell's transparent part instead of sampling a neighbour.
 */
export class NatureBillboardAtlas {
  readonly material: StandardMaterial;
  private readonly frames = new Map<string, AtlasFrame>();

  constructor(scene: Scene, sources: readonly (readonly [string, Mesh])[]) {
    if (sources.length === 0) throw new Error("Billboard atlas is empty.");
    const size = GAME_CONSTANTS.vegetation.billboardTexturePixels;
    const cell = 2 * size;
    const columns = Math.ceil(Math.sqrt(sources.length));
    const rows = Math.ceil(sources.length / columns);
    const width = columns * cell;
    const height = rows * cell;
    const pixels = new Uint8Array(width * height * 4);
    sources.forEach(([prop, source], index) => {
      const silhouette = bakePropSilhouette(source);
      const x0 = (index % columns) * cell;
      const y0 = Math.floor(index / columns) * cell;
      for (let y = 0; y < size; y++)
        pixels.set(
          silhouette.pixels.subarray(y * size * 4, (y + 1) * size * 4),
          ((y0 + y) * width + x0) * 4,
        );
      this.frames.set(prop, {
        corners: silhouetteCorners(silhouette),
        uvs: [
          x0 / width,
          y0 / height,
          (x0 + cell) / width,
          y0 / height,
          x0 / width,
          (y0 + cell) / height,
        ],
        radius: silhouetteRadius(silhouette),
      });
    });
    const texture = RawTexture.CreateRGBATexture(
      pixels,
      width,
      height,
      scene,
      false,
      false,
      Texture.NEAREST_SAMPLINGMODE,
    );
    this.material = createBillboardMaterial(
      "nature-billboard-atlas",
      texture,
      "merged",
    );
  }

  frame(prop: string): AtlasFrame {
    const frame = this.frames.get(prop);
    if (!frame) throw new Error(`Missing billboard atlas frame: ${prop}`);
    return frame;
  }

  dispose(): void {
    this.material.dispose(false, true);
    this.frames.clear();
  }
}

export interface NatureBillboardInstance {
  prop: string;
  x: number;
  y: number;
  z: number;
  scale: number;
  tint: readonly [number, number, number];
  groundCover: boolean;
  sizeBand: number;
}

/** Number of leading entries of a descending list that stay above the cut. */
function visibleCount(bands: readonly number[], cullBand: number): number {
  let low = 0;
  let high = bands.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (bands[middle] > cullBand) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * Every far nature silhouette of one chunk in a single mesh. Instances are
 * sorted large-first (solid props, then ground cover), so hiding small props
 * shortens index ranges instead of rebuilding buffers.
 */
export class NatureBillboardBatch {
  readonly mesh: Mesh;
  private readonly solidBands: number[];
  private readonly coverBands: number[];
  private readonly min: Vector3;
  private readonly max: Vector3;
  private visible: readonly [number, number] = [-1, -1];

  constructor(
    name: string,
    scene: Scene,
    atlas: NatureBillboardAtlas,
    instances: readonly NatureBillboardInstance[],
  ) {
    const bySize = (a: NatureBillboardInstance, b: NatureBillboardInstance) =>
      b.sizeBand - a.sizeBand;
    const solid = instances.filter((entry) => !entry.groundCover).sort(bySize);
    const cover = instances.filter((entry) => entry.groundCover).sort(bySize);
    this.solidBands = solid.map((entry) => entry.sizeBand);
    this.coverBands = cover.map((entry) => entry.sizeBand);
    const ordered = [...solid, ...cover];
    const count = ordered.length;
    const positions = new Float32Array(count * 9);
    const corners = new Float32Array(count * 6);
    const uvs = new Float32Array(count * 6);
    const colors = new Float32Array(count * 12);
    const indices =
      count * 3 > 0xffff
        ? new Uint32Array(count * 3)
        : new Uint16Array(count * 3);
    this.min = new Vector3(Infinity, Infinity, Infinity);
    this.max = new Vector3(-Infinity, -Infinity, -Infinity);
    ordered.forEach((entry, index) => {
      const frame = atlas.frame(entry.prop);
      for (let corner = 0; corner < 3; corner++) {
        const vertex = index * 3 + corner;
        positions.set([entry.x, entry.y, entry.z], vertex * 3);
        corners[vertex * 2] = frame.corners[corner][0] * entry.scale;
        corners[vertex * 2 + 1] = frame.corners[corner][1] * entry.scale;
        uvs[vertex * 2] = frame.uvs[corner * 2];
        uvs[vertex * 2 + 1] = frame.uvs[corner * 2 + 1];
        colors.set([...entry.tint, 1], vertex * 4);
      }
      indices.set([index * 3, index * 3 + 2, index * 3 + 1], index * 3);
      const extent = frame.radius * entry.scale;
      this.min.set(
        Math.min(this.min.x, entry.x - extent),
        Math.min(this.min.y, entry.y - extent),
        Math.min(this.min.z, entry.z - extent),
      );
      this.max.set(
        Math.max(this.max.x, entry.x + extent),
        Math.max(this.max.y, entry.y + extent),
        Math.max(this.max.z, entry.z + extent),
      );
    });
    this.mesh = new Mesh(name, scene);
    this.mesh.setVerticesData(VertexBuffer.PositionKind, positions, false, 3);
    this.mesh.setVerticesData(BILLBOARD_CORNER_KIND, corners, false, 2);
    this.mesh.setVerticesData(VertexBuffer.UVKind, uvs, false, 2);
    this.mesh.setVerticesData(VertexBuffer.ColorKind, colors, false, 4);
    this.mesh.setIndices(indices);
    this.mesh.material = atlas.material;
    this.mesh.isPickable = false;
    this.mesh.setBoundingInfo(new BoundingInfo(this.min, this.max));
    this.mesh.setEnabled(false);
  }

  /** Total and currently drawn silhouettes, for diagnostics and tests. */
  get counts(): { total: number; drawn: number } {
    return {
      total: this.solidBands.length + this.coverBands.length,
      drawn: Math.max(0, this.visible[0]) + Math.max(0, this.visible[1]),
    };
  }

  setVisibility(
    enabled: boolean,
    cullBand: number,
    groundCoverHidden: boolean,
  ): void {
    const solid = enabled ? visibleCount(this.solidBands, cullBand) : 0;
    const cover =
      enabled && !groundCoverHidden
        ? visibleCount(this.coverBands, cullBand)
        : 0;
    this.mesh.setEnabled(solid + cover > 0);
    if (solid === this.visible[0] && cover === this.visible[1]) return;
    this.visible = [solid, cover];
    const vertices = this.mesh.getTotalVertices();
    const world = this.mesh.computeWorldMatrix(true);
    this.mesh.subMeshes = [];
    const range = (start: number, length: number) => {
      if (length === 0) return;
      new SubMesh(
        0,
        0,
        vertices,
        start * 3,
        length * 3,
        this.mesh,
        undefined,
        false,
      )
        .setBoundingInfo(new BoundingInfo(this.min, this.max))
        .updateBoundingInfo(world);
    };
    if (solid + cover === this.solidBands.length + this.coverBands.length)
      range(0, solid + cover);
    else {
      range(0, solid);
      range(this.solidBands.length, cover);
    }
  }

  dispose(): void {
    this.mesh.dispose();
  }
}
