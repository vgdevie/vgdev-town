/** InfoColumns: columns over the roofs, thin instances of one box for the whole screen. */
// spec: 38#как-показываются-данные
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { BuildingSpot } from "../building-layer";
import { setInfoRole } from "../info-white";
import type { InfoPalette } from "./registry";

export interface ColumnSource {
  readonly spots: ReadonlyMap<string, readonly BuildingSpot[]>;
  readonly spotsVersion: number;
}

interface Cell {
  x: number;
  z: number;
  y: number;
  sum: number;
  count: number;
}

/** Fixed brightness of the box faces: front, back, right, left, top, bottom. */
const FACE_TONES = [0.82, 0.7, 0.9, 0.62, 1, 0.5];

export class InfoColumns {
  private readonly mesh: Mesh;
  private readonly material: StandardMaterial;
  private matrices = new Float32Array(0);
  private colors = new Float32Array(0);
  private palette: Color3[] = [];
  private aggregate: "sum" | "mean" = "mean";
  private dirty = true;
  private builtVersion = -1;
  private builtFar = false;
  private shown = false;
  /** Columns drawn by the last rebuild. */
  count = 0;

  constructor(
    scene: Scene,
    private readonly value: (origin: string) => number,
  ) {
    this.mesh = CreateBox(
      "info-columns",
      {
        size: 1,
        faceColors: FACE_TONES.map((tone) => new Color4(tone, tone, tone, 1)),
      },
      scene,
    );
    // The base stays on the roof while the height scales.
    this.mesh.bakeTransformIntoVertices(Matrix.Translation(0, 0.5, 0));
    this.material = new StandardMaterial("info-columns-material", scene);
    this.material.disableLighting = true;
    this.material.emissiveColor = Color3.White();
    this.material.specularColor = Color3.Black();
    setInfoRole(this.material, "overlay");
    this.mesh.material = this.material;
    this.mesh.isPickable = false;
    this.mesh.alwaysSelectAsActiveMesh = true;
    this.mesh.setEnabled(false);
  }

  /** `undefined` hides the columns. */
  setLayer(
    palette: InfoPalette | undefined,
    aggregate: "sum" | "mean" = "mean",
  ): void {
    this.palette = (palette ?? []).map((color) => Color3.FromHexString(color));
    this.aggregate = aggregate;
    this.shown = false;
    this.dirty = true;
    this.mesh.setEnabled(false);
  }

  setOrigin(x: number, z: number): void {
    this.mesh.position.set(-x, 0, -z);
  }

  /** Values changed; the instances are rewritten by the next `update`. */
  invalidate(): void {
    this.dirty = true;
  }

  /** `far` merges neighbouring columns into cells. */
  update(source: ColumnSource, far: boolean, visible: boolean): void {
    if (!this.palette.length || !visible) {
      if (this.shown) this.mesh.setEnabled((this.shown = false));
      return;
    }
    if (
      !this.dirty &&
      this.builtVersion === source.spotsVersion &&
      this.builtFar === far
    ) {
      if (!this.shown && this.count) this.mesh.setEnabled((this.shown = true));
      return;
    }
    this.dirty = false;
    this.builtVersion = source.spotsVersion;
    this.builtFar = far;
    this.rebuild(source, far);
    this.shown = this.count > 0;
    this.mesh.setEnabled(this.shown);
  }

  dispose(): void {
    this.mesh.dispose();
    this.material.dispose();
  }

  private rebuild(source: ColumnSource, far: boolean): void {
    let total = 0;
    for (const spots of source.spots.values()) total += spots.length;
    const resized = total * 16 > this.matrices.length;
    if (resized) {
      const capacity = Math.max(64, Math.ceil(total * 1.5));
      this.matrices = new Float32Array(capacity * 16);
      this.colors = new Float32Array(capacity * 4);
    }
    this.count = 0;
    if (far) this.writeCells(source);
    else this.writeBuildings(source);
    // A mesh without instances would draw itself: `update` disables it then.
    if (resized) {
      this.mesh.thinInstanceSetBuffer("matrix", this.matrices, 16, false);
      this.mesh.thinInstanceSetBuffer("color", this.colors, 4, false);
    } else if (this.matrices.length) {
      this.mesh.thinInstanceBufferUpdated("matrix");
      this.mesh.thinInstanceBufferUpdated("color");
    }
    if (this.matrices.length) this.mesh.thinInstanceCount = this.count;
  }

  private writeBuildings(source: ColumnSource): void {
    const { columnWidthMeters, columnMaxHeightMeters } =
      GAME_CONSTANTS.infoLayers;
    for (const spots of source.spots.values()) {
      for (const spot of spots) {
        const value = this.value(spot.origin);
        if (value === 0) continue;
        this.write(
          spot.x,
          spot.roofY,
          spot.z,
          columnWidthMeters,
          (value / 255) * columnMaxHeightMeters,
          value / 255,
        );
      }
    }
  }

  private writeCells(source: ColumnSource): void {
    const {
      columnCellTiles,
      columnCellWidthMeters,
      columnMaxHeightMeters,
      columnCellSumLimit,
    } = GAME_CONSTANTS.infoLayers;
    const size = columnCellTiles * GAME_CONSTANTS.grid.metersPerTile;
    const cells = new Map<string, Cell>();
    for (const spots of source.spots.values()) {
      for (const spot of spots) {
        const value = this.value(spot.origin);
        if (value === 0) continue;
        const x = Math.floor(spot.x / size);
        const z = Math.floor(spot.z / size);
        const key = `${x},${z}`;
        let cell = cells.get(key);
        if (!cell) {
          cell = {
            x: (x + 0.5) * size,
            z: (z + 0.5) * size,
            y: spot.roofY,
            sum: 0,
            count: 0,
          };
          cells.set(key, cell);
        }
        cell.y = Math.max(cell.y, spot.roofY);
        cell.sum += value;
        cell.count++;
      }
    }
    for (const cell of cells.values()) {
      const share =
        this.aggregate === "sum"
          ? Math.min(1, cell.sum / (255 * columnCellSumLimit))
          : cell.sum / cell.count / 255;
      const full =
        columnMaxHeightMeters *
        (this.aggregate === "sum" ? columnCellSumLimit : 1);
      this.write(
        cell.x,
        cell.y,
        cell.z,
        columnCellWidthMeters,
        share * full,
        share,
      );
    }
  }

  private write(
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    share: number,
  ): void {
    const steps = GAME_CONSTANTS.infoLayers.paletteSteps;
    const color = this.palette[Math.min(steps - 1, Math.floor(share * steps))]!;
    const matrix = this.count * 16;
    const data = this.matrices;
    data[matrix] = width;
    data[matrix + 5] = height;
    data[matrix + 10] = width;
    data[matrix + 12] = x;
    data[matrix + 13] = y + GAME_CONSTANTS.infoLayers.columnRoofGapMeters;
    data[matrix + 14] = z;
    data[matrix + 15] = 1;
    const at = this.count * 4;
    this.colors[at] = color.r;
    this.colors[at + 1] = color.g;
    this.colors[at + 2] = color.b;
    this.colors[at + 3] = 1;
    this.count++;
  }
}
