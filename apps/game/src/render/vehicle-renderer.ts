import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import {
  Matrix,
  Quaternion,
  Vector3,
} from "@babylonjs/core/Maths/math.vector.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { VehicleFrameMessage } from "@vgdev/shared";

const COMPONENTS_PER_VEHICLE = 5;
const MATRIX_COMPONENTS = 16;
const VEHICLE_RENDER = GAME_CONSTANTS.traffic.vehicleRender;
const VEHICLE_TYPES = [
  {
    id: "car_a",
    color: "#c75d4d",
    length: GAME_CONSTANTS.traffic.vehicles.carA.lengthMeters,
    width: GAME_CONSTANTS.traffic.vehicles.carA.widthMeters,
  },
  {
    id: "car_b",
    color: "#4b8fa8",
    length: GAME_CONSTANTS.traffic.vehicles.carB.lengthMeters,
    width: GAME_CONSTANTS.traffic.vehicles.carB.widthMeters,
  },
  {
    id: "truck",
    color: "#b98c54",
    length: GAME_CONSTANTS.traffic.vehicles.truck.lengthMeters,
    width: GAME_CONSTANTS.traffic.vehicles.truck.widthMeters,
  },
  {
    id: "bus",
    color: "#d0b64e",
    length: GAME_CONSTANTS.traffic.vehicles.bus.lengthMeters,
    width: GAME_CONSTANTS.traffic.vehicles.bus.widthMeters,
  },
] as const;

interface InstanceBatch {
  mesh: Mesh;
  matrices: Float32Array;
  count: number;
  basePosition: Vector3;
}

interface VehicleTypeBatches {
  model: InstanceBatch;
  box: InstanceBatch;
}

export type VehicleFrame = VehicleFrameMessage;

function box(
  scene: Scene,
  name: string,
  width: number,
  height: number,
  depth: number,
  position: readonly [number, number, number],
): Mesh {
  const mesh = MeshBuilder.CreateBox(name, { width, height, depth }, scene);
  mesh.position.set(...position);
  return mesh;
}

function createModel(
  scene: Scene,
  index: number,
): { mesh: Mesh; material: StandardMaterial } {
  const { id, length, width, color } = VEHICLE_TYPES[index]!;
  const name = `vehicle-${id}-model`;
  const material = new StandardMaterial(`${name}-material`, scene);
  material.diffuseColor = Color3.FromHexString(color);
  material.emissiveColor = Color3.FromHexString("#211b12");
  const parts: Mesh[] = [
    box(scene, `${name}-body`, width, VEHICLE_RENDER.bodyHeightMeters, length, [
      0,
      VEHICLE_RENDER.bodyCenterHeightMeters,
      0,
    ]),
    box(
      scene,
      `${name}-cabin`,
      width * VEHICLE_RENDER.cabinWidthRatio,
      VEHICLE_RENDER.cabinHeightMeters,
      length * VEHICLE_RENDER.cabinLengthRatio,
      [
        0,
        VEHICLE_RENDER.cabinCenterHeightMeters,
        -length * VEHICLE_RENDER.cabinOffsetRatio,
      ],
    ),
    box(
      scene,
      `${name}-front-lights`,
      width * VEHICLE_RENDER.frontLightWidthRatio,
      VEHICLE_RENDER.frontLightHeightMeters,
      GAME_CONSTANTS.grid.metersPerPixel,
      [0, VEHICLE_RENDER.frontLightCenterHeightMeters, length / 2],
    ),
    box(
      scene,
      `${name}-rear-bumper`,
      width * VEHICLE_RENDER.rearBumperWidthRatio,
      VEHICLE_RENDER.rearBumperHeightMeters,
      GAME_CONSTANTS.grid.metersPerPixel,
      [0, VEHICLE_RENDER.rearBumperCenterHeightMeters, -length / 2],
    ),
  ];
  const wheelRadius = VEHICLE_RENDER.wheelRadiusMeters;
  const wheelWidth = VEHICLE_RENDER.wheelWidthMeters;
  for (const x of [-width / 2, width / 2]) {
    for (const z of [
      -length * VEHICLE_RENDER.wheelOffsetRatio,
      length * VEHICLE_RENDER.wheelOffsetRatio,
    ]) {
      const wheel = MeshBuilder.CreateCylinder(
        `${name}-wheel-${x}-${z}`,
        {
          diameter: wheelRadius * 2,
          height: wheelWidth,
          tessellation: VEHICLE_RENDER.wheelTessellation,
        },
        scene,
      );
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(x, wheelRadius, z);
      parts.push(wheel);
    }
  }
  for (const part of parts) part.material = material;
  const mesh = Mesh.MergeMeshes(parts, true, true, undefined, false, false);
  if (!mesh) throw new Error("Unable to create a vehicle model.");
  mesh.name = name;
  mesh.material = material;
  mesh.isPickable = false;
  mesh.setEnabled(false);
  return { mesh, material };
}

function createBox(
  scene: Scene,
  index: number,
  color: string,
): { mesh: Mesh; material: StandardMaterial } {
  const { id, length, width } = VEHICLE_TYPES[index]!;
  const name = `vehicle-${id}-box`;
  const mesh = MeshBuilder.CreateBox(
    name,
    { width, height: VEHICLE_RENDER.boxHeightMeters, depth: length },
    scene,
  );
  mesh.position.y = VEHICLE_RENDER.boxCenterHeightMeters;
  const material = new StandardMaterial(`${name}-material`, scene);
  material.diffuseColor = Color3.FromHexString(color);
  mesh.material = material;
  mesh.isPickable = false;
  mesh.setEnabled(false);
  return { mesh, material };
}

function cloneBatch(template: Mesh, name: string): InstanceBatch {
  const mesh = template.clone(name);
  if (!mesh) throw new Error("Unable to create a vehicle instance batch.");
  mesh.isPickable = false;
  mesh.setEnabled(false);
  return {
    mesh,
    matrices: new Float32Array(0),
    count: 0,
    basePosition: mesh.position.clone(),
  };
}

export class VehicleRenderer {
  private readonly batches: VehicleTypeBatches[];
  private readonly templates: Mesh[] = [];
  private readonly materials: StandardMaterial[] = [];
  private originX = 0;
  private originZ = 0;
  private lods = new Int8Array(0);
  private readonly scale = new Vector3(1, 1, 1);
  private readonly rotation = new Quaternion();
  private readonly translation = new Vector3();
  private readonly matrix = new Matrix();

  constructor(scene: Scene) {
    this.batches = VEHICLE_TYPES.map(({ color, id }, index) => {
      const model = createModel(scene, index);
      const box = createBox(scene, index, color);
      const modelBatch = cloneBatch(model.mesh, `vehicles-${id}-model`);
      const boxBatch = cloneBatch(box.mesh, `vehicles-${id}-box`);
      this.templates.push(model.mesh, box.mesh);
      this.materials.push(model.material, box.material);
      return { model: modelBatch, box: boxBatch };
    });
  }

  get drawCallCount(): number {
    return this.batches.reduce(
      (count, batch) =>
        count + Number(batch.model.count > 0) + Number(batch.box.count > 0),
      0,
    );
  }

  setOrigin(x: number, z: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      throw new RangeError("Vehicle origin must be finite.");
    }
    const shiftX = this.originX - x;
    const shiftZ = this.originZ - z;
    for (const batch of this.batches) {
      for (const instance of [batch.model, batch.box]) {
        instance.mesh.position.x += shiftX;
        instance.mesh.position.z += shiftZ;
      }
    }
    this.originX = x;
    this.originZ = z;
  }

  update(frame: VehicleFrame, cameraTarget: Vector3): void {
    if (
      !Number.isSafeInteger(frame.tick) ||
      !Number.isSafeInteger(frame.count) ||
      frame.count < 0 ||
      frame.count > GAME_CONSTANTS.traffic.defaultAgentCapacity
    ) {
      throw new RangeError("Vehicle frame header is invalid.");
    }
    const values = new Float64Array(frame.buffer);
    if (values.length !== frame.count * COMPONENTS_PER_VEHICLE) {
      throw new RangeError("Vehicle frame buffer has an invalid length.");
    }
    if (
      !Number.isFinite(cameraTarget.x) ||
      !Number.isFinite(cameraTarget.y) ||
      !Number.isFinite(cameraTarget.z)
    ) {
      throw new RangeError("Vehicle camera target must be finite.");
    }

    const counts = this.batches.map(() => [0, 0]);
    if (this.lods.length < frame.count) this.lods = new Int8Array(frame.count);
    const modelDistance = VEHICLE_RENDER.modelLodDistanceMeters;
    const boxDistance = VEHICLE_RENDER.boxLodDistanceMeters;
    for (let vehicle = 0; vehicle < frame.count; vehicle += 1) {
      const offset = vehicle * COMPONENTS_PER_VEHICLE;
      const x = values[offset];
      const y = values[offset + 1];
      const z = values[offset + 2];
      const yaw = values[offset + 3];
      const type = values[offset + 4];
      if (
        x === undefined ||
        y === undefined ||
        z === undefined ||
        yaw === undefined ||
        type === undefined ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(z) ||
        !Number.isFinite(yaw) ||
        !Number.isInteger(type) ||
        type < 0 ||
        type >= this.batches.length
      ) {
        throw new RangeError("Vehicle frame contains an invalid entry.");
      }
      const distance = Math.hypot(
        x - cameraTarget.x,
        y - cameraTarget.y,
        z - cameraTarget.z,
      );
      const lod =
        distance <= modelDistance ? 0 : distance <= boxDistance ? 1 : -1;
      this.lods[vehicle] = lod;
      if (lod >= 0) counts[type]![lod] += 1;
    }

    for (let type = 0; type < this.batches.length; type += 1) {
      const group = this.batches[type]!;
      this.updateBatch(group.model, counts[type]![0]!);
      this.updateBatch(group.box, counts[type]![1]!);
    }

    const written = this.batches.map(() => [0, 0]);
    for (let vehicle = 0; vehicle < frame.count; vehicle += 1) {
      const offset = vehicle * COMPONENTS_PER_VEHICLE;
      const x = values[offset]!;
      const y = values[offset + 1]!;
      const z = values[offset + 2]!;
      const yaw = values[offset + 3]!;
      const type = values[offset + 4]!;
      const lod = this.lods[vehicle]!;
      if (lod < 0) continue;
      const batch = this.batches[type]![lod === 0 ? "model" : "box"];
      const instanceIndex = written[type]![lod]!;
      this.translation.set(x, y, z);
      this.rotation.set(0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2));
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
      written[type]![lod] = instanceIndex + 1;
    }

    for (let type = 0; type < this.batches.length; type += 1) {
      const group = this.batches[type]!;
      if (group.model.count > 0) {
        group.model.mesh.thinInstanceBufferUpdated("matrix");
        group.model.mesh.thinInstanceRefreshBoundingInfo(true);
      }
      if (group.box.count > 0) {
        group.box.mesh.thinInstanceBufferUpdated("matrix");
        group.box.mesh.thinInstanceRefreshBoundingInfo(true);
      }
    }
  }

  dispose(): void {
    for (const batch of this.batches) {
      batch.model.mesh.dispose(false, false);
      batch.box.mesh.dispose(false, false);
    }
    for (const template of this.templates) template.dispose(false, false);
    for (const material of this.materials) material.dispose();
  }

  private updateBatch(batch: InstanceBatch, count: number): void {
    batch.count = count;
    batch.mesh.position.copyFrom(batch.basePosition);
    batch.mesh.setEnabled(count > 0);
    if (count === 0) return;
    const requiredLength = count * MATRIX_COMPONENTS;
    if (batch.matrices.length < requiredLength) {
      batch.matrices = new Float32Array(requiredLength);
      batch.mesh.thinInstanceSetBuffer(
        "matrix",
        batch.matrices,
        MATRIX_COMPONENTS,
        false,
      );
    }
    batch.mesh.thinInstanceCount = count;
  }
}
