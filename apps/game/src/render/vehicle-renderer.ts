/** VehicleRenderer: instanced drawing of traffic frames, with far-zoom rectangles and picking. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import {
  Matrix,
  Quaternion,
  Vector3,
} from "@babylonjs/core/Maths/math.vector.js";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { VehicleFrameMessage } from "@vgdev/shared";
import {
  CAB_ATTRIBUTE,
  createShapeModel,
  createVehicleRect,
  PAINT_ATTRIBUTE,
  TRAFFIC_TYPE_COUNT,
  trafficShapeIndex,
  VEHICLE_SHAPES,
  vehiclePaint,
  vehicleRectColorToRef,
} from "./vehicle-models";

export { averageVehicleColor, createVehicleModel } from "./vehicle-models";

const COMPONENTS_PER_VEHICLE = GAME_CONSTANTS.traffic.vehicleFrameComponents;
const MATRIX_COMPONENTS = 16;
const VEHICLE_RENDER = GAME_CONSTANTS.traffic.vehicleRender;
/** One rectangle batch per simulation type: all shapes of a type share a footprint. */
const RECT_SHAPES = ["car_a", "car_b", "truck", "bus"].map((id) =>
  VEHICLE_SHAPES.find((shape) => shape.id === id)!,
);

interface InstanceAttribute {
  kind: string;
  stride: number;
  data: Float32Array;
}

interface InstanceBatch {
  mesh: Mesh;
  matrices: Float32Array;
  attributes: InstanceAttribute[];
  count: number;
  basePosition: Vector3;
}

export type VehicleFrame = VehicleFrameMessage;

function cloneBatch(
  template: Mesh,
  name: string,
  attributes: readonly (readonly [string, number])[],
): InstanceBatch {
  const mesh = template.clone(name);
  if (!mesh) throw new Error("Unable to create a vehicle instance batch.");
  mesh.isPickable = false;
  mesh.setEnabled(false);
  return {
    mesh,
    matrices: new Float32Array(0),
    attributes: attributes.map(([kind, stride]) => ({
      kind,
      stride,
      data: new Float32Array(0),
    })),
    count: 0,
    basePosition: mesh.position.clone(),
  };
}

export class VehicleRenderer {
  private readonly models: InstanceBatch[];
  private readonly rects: InstanceBatch[];
  private readonly templates: Mesh[] = [];
  private readonly materials: StandardMaterial[] = [];
  private originX = 0;
  private originZ = 0;
  private hidden = false;
  /** Target batch per vehicle: model shape, or rectangle type offset by the shape count. */
  private slots = new Int8Array(0);
  private rectOnly = false;
  private sparseUpdates = false;
  private lastLayoutAt = -Infinity;
  private frameValues = new Float64Array(0);
  private frameSeeds = new Uint32Array(0);
  private frameCount = 0;
  private frameShiftX = 0;
  private frameShiftZ = 0;
  private readonly target = new Vector3();
  private readonly scale = new Vector3(1, 1, 1);
  private readonly rotation = new Quaternion();
  private readonly translation = new Vector3();
  private readonly matrix = new Matrix();

  constructor(private readonly scene: Scene) {
    this.models = VEHICLE_SHAPES.map((shape) => {
      const { mesh, material } = createShapeModel(scene, shape, null);
      this.templates.push(mesh);
      this.materials.push(material);
      return cloneBatch(mesh, `vehicles-${shape.id}-model`, [
        [PAINT_ATTRIBUTE, 3],
        [CAB_ATTRIBUTE, 3],
      ]);
    });
    this.rects = RECT_SHAPES.map((shape) => {
      const { mesh, material } = createVehicleRect(
        scene,
        `vehicle-${shape.id}-rect`,
        shape.width,
        shape.length,
      );
      material.diffuseColor = Color3.White();
      this.templates.push(mesh);
      this.materials.push(material);
      return cloneBatch(mesh, `vehicles-${shape.id}-rect`, [["color", 4]]);
    });
  }

  get drawCallCount(): number {
    if (this.hidden) return 0;
    return [...this.models, ...this.rects].filter((batch) => batch.count > 0)
      .length;
  }

  /** Vehicles are not drawn in the white world of information layers. */
  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    for (const { mesh } of [...this.models, ...this.rects]) {
      mesh.isVisible = !hidden;
    }
  }

  /** True when the camera is zoomed out far enough to draw only rectangles. */
  get rectLodActive(): boolean {
    return this.rectOnly;
  }

  get vehicleCount(): number {
    return this.frameCount;
  }

  get sparseUpdatesActive(): boolean {
    return this.sparseUpdates;
  }

  setOrigin(x: number, z: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      throw new RangeError("Vehicle origin must be finite.");
    }
    const shiftX = this.originX - x;
    const shiftZ = this.originZ - z;
    if (shiftX !== 0 || shiftZ !== 0) this.lastLayoutAt = -Infinity;
    for (const instance of [...this.models, ...this.rects]) {
      instance.mesh.position.x += shiftX;
      instance.mesh.position.z += shiftZ;
    }
    this.frameShiftX += shiftX;
    this.frameShiftZ += shiftZ;
    this.originX = x;
    this.originZ = z;
  }

  /** Switches every vehicle to rectangles at far zoom (with hysteresis). */
  setViewHeight(
    viewHeight: number,
    threshold: number = VEHICLE_RENDER.rectLodViewHeightMeters,
  ): void {
    if (
      !Number.isFinite(viewHeight) ||
      viewHeight <= 0 ||
      !Number.isFinite(threshold) ||
      threshold <= 0
    ) {
      throw new RangeError(
        "Vehicle LOD view height must be finite and positive.",
      );
    }
    const { lodHysteresisFraction, sparseUpdateViewHeightMeters } =
      VEHICLE_RENDER;
    const release = 1 - lodHysteresisFraction;
    this.sparseUpdates =
      viewHeight >=
      sparseUpdateViewHeightMeters * (this.sparseUpdates ? release : 1);
    const next = this.rectOnly
      ? viewHeight >= threshold * release
      : viewHeight >= threshold;
    if (next === this.rectOnly) return;
    this.rectOnly = next;
    this.layout();
  }

  /** Returns whether this snapshot became the one used for rendering and picking. */
  update(
    frame: VehicleFrame,
    cameraTarget: Vector3,
    now = performance.now(),
  ): boolean {
    if (
      !Number.isSafeInteger(frame.tick) ||
      !Number.isSafeInteger(frame.count) ||
      frame.count < 0 ||
      frame.count > GAME_CONSTANTS.traffic.defaultAgentCapacity
    ) {
      throw new RangeError("Vehicle frame header is invalid.");
    }
    const values = new Float64Array(frame.buffer);
    if (
      values.length !== frame.count * COMPONENTS_PER_VEHICLE ||
      frame.vehicleIds.length !== frame.count
    ) {
      throw new RangeError("Vehicle frame buffer has an invalid length.");
    }
    if (
      !Number.isFinite(cameraTarget.x) ||
      !Number.isFinite(cameraTarget.y) ||
      !Number.isFinite(cameraTarget.z)
    ) {
      throw new RangeError("Vehicle camera target must be finite.");
    }
    for (let vehicle = 0; vehicle < frame.count; vehicle += 1) {
      const offset = vehicle * COMPONENTS_PER_VEHICLE;
      const type = values[offset + 5]!;
      if (
        !Number.isFinite(values[offset]!) ||
        !Number.isFinite(values[offset + 1]!) ||
        !Number.isFinite(values[offset + 2]!) ||
        !Number.isFinite(values[offset + 3]!) ||
        !Number.isFinite(values[offset + 4]!) ||
        !Number.isInteger(type) ||
        type < 0 ||
        type >= TRAFFIC_TYPE_COUNT
      ) {
        throw new RangeError("Vehicle frame contains an invalid entry.");
      }
    }
    if (
      this.sparseUpdates &&
      now - this.lastLayoutAt < VEHICLE_RENDER.sparseUpdateIntervalMs
    )
      return false;
    this.frameValues = values;
    this.frameCount = frame.count;
    if (this.frameSeeds.length < frame.count) {
      this.frameSeeds = new Uint32Array(frame.count);
    }
    for (let vehicle = 0; vehicle < frame.count; vehicle += 1) {
      this.frameSeeds[vehicle] = Number(
        BigInt.asUintN(32, frame.vehicleIds[vehicle]!),
      );
    }
    this.frameShiftX = 0;
    this.frameShiftZ = 0;
    this.target.copyFrom(cameraTarget);
    this.layout();
    this.lastLayoutAt = now;
    return true;
  }

  dispose(): void {
    for (const batch of [...this.models, ...this.rects]) {
      batch.mesh.dispose(false, false);
    }
    for (const template of this.templates) template.dispose(false, false);
    for (const material of this.materials) material.dispose();
  }

  private layout(): void {
    const values = this.frameValues;
    const count = this.frameCount;
    const batches = [...this.models, ...this.rects];
    const counts = batches.map(() => 0);
    if (this.slots.length < count) this.slots = new Int8Array(count);
    const modelDistance = VEHICLE_RENDER.modelLodDistanceMeters;
    const cullDistance = VEHICLE_RENDER.cullDistanceMeters;
    for (let vehicle = 0; vehicle < count; vehicle += 1) {
      const offset = vehicle * COMPONENTS_PER_VEHICLE;
      const distance = Math.hypot(
        values[offset]! - this.target.x,
        values[offset + 1]! - this.target.y,
        values[offset + 2]! - this.target.z,
      );
      const type = values[offset + 5]!;
      const slot =
        distance > cullDistance
          ? -1
          : !this.rectOnly && distance <= modelDistance
            ? trafficShapeIndex(type, this.frameSeeds[vehicle]!)
            : this.models.length + type;
      this.slots[vehicle] = slot;
      if (slot >= 0) counts[slot]! += 1;
    }

    for (const [slot, batch] of batches.entries()) {
      this.updateBatch(batch, counts[slot]!);
    }

    const written = batches.map(() => 0);
    for (let vehicle = 0; vehicle < count; vehicle += 1) {
      const slot = this.slots[vehicle]!;
      if (slot < 0) continue;
      const offset = vehicle * COMPONENTS_PER_VEHICLE;
      const yaw = values[offset + 3]!;
      const pitch = values[offset + 4]!;
      const batch = batches[slot]!;
      const instanceIndex = written[slot]!;
      this.translation.set(
        values[offset]! + this.frameShiftX,
        values[offset + 1]!,
        values[offset + 2]! + this.frameShiftZ,
      );
      Quaternion.RotationYawPitchRollToRef(yaw, pitch, 0, this.rotation);
      Matrix.ComposeToRef(
        this.scale,
        this.rotation,
        this.translation,
        this.matrix,
      );
      this.matrix.copyToArray(
        batch.matrices,
        instanceIndex * MATRIX_COMPONENTS,
      );
      this.writePaint(vehicle, slot, batch, instanceIndex);
      written[slot] = instanceIndex + 1;
    }

    for (const batch of batches) {
      if (batch.count === 0) continue;
      batch.mesh.thinInstanceBufferUpdated("matrix");
      for (const { kind } of batch.attributes) {
        batch.mesh.thinInstanceBufferUpdated(kind);
      }
      batch.mesh.thinInstanceRefreshBoundingInfo(true);
    }
  }

  private writePaint(
    vehicle: number,
    slot: number,
    batch: InstanceBatch,
    index: number,
  ): void {
    const seed = this.frameSeeds[vehicle]!;
    if (slot < this.models.length) {
      const { paint, cab } = vehiclePaint(slot, seed);
      paint.toArray(batch.attributes[0]!.data, index * 3);
      cab.toArray(batch.attributes[1]!.data, index * 3);
      return;
    }
    const type = this.frameValues[vehicle * COMPONENTS_PER_VEHICLE + 5]!;
    // The far rectangle keeps the color of the shape drawn up close.
    const shape = trafficShapeIndex(type, seed);
    vehicleRectColorToRef(
      this.scene,
      shape,
      vehiclePaint(shape, seed),
      batch.attributes[0]!.data,
      index * 4,
    );
  }

  private updateBatch(batch: InstanceBatch, count: number): void {
    batch.count = count;
    batch.mesh.position.copyFrom(batch.basePosition);
    batch.mesh.setEnabled(count > 0);
    if (count === 0) {
      if (batch.matrices.length > 0) batch.mesh.thinInstanceCount = 0;
      return;
    }
    const requiredLength = count * MATRIX_COMPONENTS;
    if (batch.matrices.length < requiredLength) {
      batch.matrices = new Float32Array(requiredLength);
      batch.mesh.thinInstanceSetBuffer(
        "matrix",
        batch.matrices,
        MATRIX_COMPONENTS,
        false,
      );
      for (const attribute of batch.attributes) {
        attribute.data = new Float32Array(count * attribute.stride);
        batch.mesh.thinInstanceSetBuffer(
          attribute.kind,
          attribute.data,
          attribute.stride,
          false,
        );
      }
    }
    batch.mesh.thinInstanceCount = count;
  }
}
