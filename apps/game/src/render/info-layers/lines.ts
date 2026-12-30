/** InfoLines: coloured ribbons along the lanes, one batch per chunk. */
// spec: 38#как-показываются-данные
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { setInfoRole } from "../info-white";
import type { InfoPalette } from "./registry";

/** Floats of one segment in `LayerChunkData.lines`. */
const STRIDE = 7;

interface LineBatch {
  mesh: Mesh;
  cx: number;
  cz: number;
  segments: number;
}

/** Ribbon vertices and colours of the segments of one chunk. */
export function lineRibbons(
  segments: Float32Array,
  palette: readonly Color3[],
  fullLane = false,
): { positions: Float32Array; colors: Float32Array; indices: Uint32Array } {
  const {
    paletteSteps,
    lineMinWidthMeters,
    lineMaxWidthMeters,
    lineLiftMeters,
  } = GAME_CONSTANTS.infoLayers;
  const count = segments.length / STRIDE;
  const positions = new Float32Array(count * 12);
  const colors = new Float32Array(count * 16);
  const indices = new Uint32Array(count * 6);
  for (let index = 0; index < count; index++) {
    const start = index * STRIDE;
    const [x0, y0, z0, x1, y1, z1, value] = segments.subarray(
      start,
      start + STRIDE,
    ) as unknown as number[];
    const step = Math.min(
      paletteSteps - 1,
      Math.floor(((value! - 1) * paletteSteps) / 255),
    );
    // No data draws nothing: the white road shows through.
    const width =
      value === 0
        ? 0
        : fullLane
          ? GAME_CONSTANTS.roads.laneWidthPixels *
            GAME_CONSTANTS.grid.metersPerPixel
          : lineMinWidthMeters +
            ((lineMaxWidthMeters - lineMinWidthMeters) * step) /
              (paletteSteps - 1);
    const length = Math.hypot(x1! - x0!, z1! - z0!) || 1;
    const sideX = (-(z1! - z0!) / length) * (width / 2);
    const sideZ = ((x1! - x0!) / length) * (width / 2);
    positions.set(
      [
        x0! + sideX,
        y0! + lineLiftMeters,
        z0! + sideZ,
        x0! - sideX,
        y0! + lineLiftMeters,
        z0! - sideZ,
        x1! + sideX,
        y1! + lineLiftMeters,
        z1! + sideZ,
        x1! - sideX,
        y1! + lineLiftMeters,
        z1! - sideZ,
      ],
      index * 12,
    );
    const color = palette[Math.max(0, step)]!;
    for (let vertex = 0; vertex < 4; vertex++)
      colors.set([color.r, color.g, color.b, 1], index * 16 + vertex * 4);
    const base = index * 4;
    indices.set(
      [base, base + 1, base + 2, base + 2, base + 1, base + 3],
      index * 6,
    );
  }
  return { positions, colors, indices };
}

export class InfoLines {
  private readonly batches = new Map<string, LineBatch>();
  private readonly material: StandardMaterial;
  private palette: Color3[] = [];
  private originX = 0;
  private originZ = 0;
  private visible = true;

  constructor(private readonly scene: Scene) {
    this.material = new StandardMaterial("info-lines-material", scene);
    this.material.disableLighting = true;
    this.material.emissiveColor = Color3.White();
    this.material.specularColor = Color3.Black();
    this.material.backFaceCulling = false;
    setInfoRole(this.material, "overlay");
  }

  private fullLane = false;
  setLayer(palette: InfoPalette | undefined, fullLane = false): void {
    this.fullLane = fullLane;
    this.clear();
    this.palette = (palette ?? []).map((color) => Color3.FromHexString(color));
  }

  set(cx: number, cz: number, segments: Float32Array): void {
    const key = `${cx},${cz}`;
    const count = segments.length / STRIDE;
    if (!count || !this.palette.length) {
      this.remove(key);
      return;
    }
    const ribbons = lineRibbons(segments, this.palette, this.fullLane);
    let batch = this.batches.get(key);
    if (batch && batch.segments === count) {
      batch.mesh.updateVerticesData(
        VertexBuffer.PositionKind,
        ribbons.positions,
      );
      batch.mesh.updateVerticesData(VertexBuffer.ColorKind, ribbons.colors);
      batch.mesh.refreshBoundingInfo();
      return;
    }
    this.remove(key);
    const mesh = new Mesh(`info-lines-${key}`, this.scene);
    const data = new VertexData();
    data.positions = ribbons.positions;
    data.colors = ribbons.colors;
    data.indices = ribbons.indices;
    data.applyToMesh(mesh, true);
    mesh.hasVertexAlpha = false;
    mesh.material = this.material;
    mesh.isPickable = false;
    mesh.setEnabled(this.visible);
    batch = { mesh, cx, cz, segments: count };
    this.batches.set(key, batch);
    this.position(batch);
  }

  remove(key: string): void {
    this.batches.get(key)?.mesh.dispose();
    this.batches.delete(key);
  }

  clear(): void {
    for (const key of [...this.batches.keys()]) this.remove(key);
  }

  setOrigin(x: number, z: number): void {
    this.originX = x;
    this.originZ = z;
    for (const batch of this.batches.values()) this.position(batch);
  }

  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    for (const { mesh } of this.batches.values()) mesh.setEnabled(visible);
  }

  dispose(): void {
    this.clear();
    this.material.dispose();
  }

  private position({ mesh, cx, cz }: LineBatch): void {
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    mesh.position.set(cx * size - this.originX, 0, cz * size - this.originZ);
  }
}
