/** Bakes prop silhouette atlases and draws far nature and decoration as merged billboards. */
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
  isBlenderProp,
  isEffectOnlyProp,
  PROP_CATALOG,
  type PropDefinition,
} from "../../../../assets/props/catalog.mts";
import { createTreeTemplate } from "../streaming/vegetation";
import { createPropModel } from "./prop-model";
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

export const LEGACY_TREE_BILLBOARD = "legacy-tree";

/** Each cell contains a silhouette and the transparent overhang of its triangle. */
function bakeAtlas(
  scene: Scene,
  definitions: readonly (PropDefinition | undefined)[],
) {
  const size = GAME_CONSTANTS.vegetation.billboardTexturePixels;
  const cell = 2 * size;
  const columns = Math.ceil(Math.sqrt(definitions.length));
  const rows = Math.ceil(definitions.length / columns);
  const width = columns * cell;
  const height = rows * cell;
  const pixels = new Uint8Array(width * height * 4);
  const frames = new Map<string, AtlasFrame>();
  definitions.forEach((definition, index) => {
    const prop = definition?.id ?? LEGACY_TREE_BILLBOARD;
    const source = definition
      ? createPropModel(scene, definition, 1)
      : createTreeTemplate(scene, true);
    const silhouette = (() => {
      try {
        return bakePropSilhouette(source);
      } finally {
        source.dispose(false, true);
      }
    })();
    const x0 = (index % columns) * cell;
    const y0 = Math.floor(index / columns) * cell;
    for (let y = 0; y < size; y++)
      pixels.set(
        silhouette.pixels.subarray(y * size * 4, (y + 1) * size * 4),
        ((y0 + y) * width + x0) * 4,
      );
    frames.set(prop, {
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
  return { pixels, width, height, frames };
}

export function bakeDecorationAtlases(scene: Scene) {
  return {
    builtIn: bakeAtlas(scene, [
      ...PROP_CATALOG.filter((prop) => !isBlenderProp(prop)),
      undefined,
    ]),
    blender: bakeAtlas(
      scene,
      PROP_CATALOG.filter(
        (prop) => isBlenderProp(prop) && !isEffectOnlyProp(prop),
      ),
    ),
  };
}

export class NatureBillboardAtlas {
  readonly material: StandardMaterial;
  private readonly frames: Map<string, AtlasFrame>;
  private readonly blenderTexture: RawTexture;

  constructor(scene: Scene) {
    const { builtIn, blender } = bakeDecorationAtlases(scene);
    this.frames = builtIn.frames;
    for (const [id, frame] of blender.frames) {
      this.frames.set(id, {
        ...frame,
        uvs: frame.uvs.map((uv, index) => (index % 2 === 0 ? -1 - uv : uv)),
      });
    }
    const texture = ({ pixels, width, height }: ReturnType<typeof bakeAtlas>) =>
      RawTexture.CreateRGBATexture(
        pixels,
        width,
        height,
        scene,
        false,
        false,
        Texture.NEAREST_SAMPLINGMODE,
      );
    this.blenderTexture = texture(blender);
    this.material = createBillboardMaterial(
      "nature-billboard-atlas",
      texture(builtIn),
      this.blenderTexture,
    );
  }

  frame(prop: string): AtlasFrame {
    const frame = this.frames.get(prop);
    if (!frame) throw new Error(`Missing billboard atlas frame: ${prop}`);
    return frame;
  }

  dispose(): void {
    this.material.dispose(false, true);
    this.blenderTexture.dispose();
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
  /** Belongs to a building lot rather than to nature. */
  lot?: boolean;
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

/** Lot props are hidden and only some nature silhouettes stay in the white world. */
function infoAlpha({ lot, groundCover, x, z }: NatureBillboardInstance): number {
  if (lot) return 0.25;
  if (groundCover) return 0.5;
  const hash = Math.abs(x * 0.7548776662 + z * 0.5698402909) % 1;
  return hash < GAME_CONSTANTS.infoLayers.treeKeepFraction ? 1 : 0.5;
}

/**
 * Every far decoration silhouette of one chunk in a single draw.
 */
export class NatureBillboardBatch {
  readonly mesh: Mesh;
  private readonly solidBands: number[];
  private readonly coverBands: number[];
  private readonly range: SubMesh;

  constructor(
    name: string,
    scene: Scene,
    atlas: NatureBillboardAtlas,
    instances: readonly NatureBillboardInstance[],
  ) {
    const bySize = (a: NatureBillboardInstance, b: NatureBillboardInstance) =>
      b.sizeBand - a.sizeBand ||
      a.x - b.x ||
      a.z - b.z ||
      a.y - b.y ||
      (a.prop < b.prop ? -1 : a.prop > b.prop ? 1 : 0) ||
      a.scale - b.scale ||
      a.tint[0] - b.tint[0] ||
      a.tint[1] - b.tint[1] ||
      a.tint[2] - b.tint[2];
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
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    ordered.forEach((entry, index) => {
      const frame = atlas.frame(entry.prop);
      for (let corner = 0; corner < 3; corner++) {
        const vertex = index * 3 + corner;
        positions.set([entry.x, entry.y, entry.z], vertex * 3);
        corners[vertex * 2] = frame.corners[corner][0] * entry.scale;
        corners[vertex * 2 + 1] = frame.corners[corner][1] * entry.scale;
        uvs[vertex * 2] = frame.uvs[corner * 2];
        uvs[vertex * 2 + 1] = frame.uvs[corner * 2 + 1];
        colors.set([...entry.tint, infoAlpha(entry)], vertex * 4);
      }
      // The largest solid and cover props meet in the middle: both visible
      // groups are contiguous even when each loses its smaller entries.
      const slot = entry.groundCover ? index : solid.length - 1 - index;
      indices.set([index * 3, index * 3 + 2, index * 3 + 1], slot * 3);
      const extent = frame.radius * entry.scale;
      min.set(
        Math.min(min.x, entry.x - extent),
        Math.min(min.y, entry.y - extent),
        Math.min(min.z, entry.z - extent),
      );
      max.set(
        Math.max(max.x, entry.x + extent),
        Math.max(max.y, entry.y + extent),
        Math.max(max.z, entry.z + extent),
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
    const bounds = new BoundingInfo(min, max);
    this.mesh.setBoundingInfo(bounds);
    this.mesh.releaseSubMeshes();
    this.range = new SubMesh(
      0,
      0,
      count * 3,
      0,
      0,
      this.mesh,
      undefined,
      false,
    );
    this.range.setBoundingInfo(bounds);
    this.mesh.setEnabled(false);
  }

  /** Total and currently drawn silhouettes, for diagnostics and tests. */
  get counts(): { total: number; drawn: number } {
    return {
      total: this.solidBands.length + this.coverBands.length,
      drawn: this.range.indexCount / 3,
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
    this.range.indexStart = (this.solidBands.length - solid) * 3;
    this.range.indexCount = (solid + cover) * 3;
  }

  dispose(): void {
    this.mesh.dispose();
  }
}
