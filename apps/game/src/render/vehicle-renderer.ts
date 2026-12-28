import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import {
  Matrix,
  Quaternion,
  Vector3,
} from "@babylonjs/core/Maths/math.vector.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { VehicleFrameMessage } from "@vgdev/shared";

const COMPONENTS_PER_VEHICLE = GAME_CONSTANTS.traffic.vehicleFrameComponents;
const MATRIX_COMPONENTS = 16;
const VEHICLE_RENDER = GAME_CONSTANTS.traffic.vehicleRender;
const MODELS = VEHICLE_RENDER.models;
const VEHICLES = GAME_CONSTANTS.traffic.vehicles;
const GLASS = "#26333d";
const DARK = "#2a2a2c";
const HEADLIGHT = "#f2e6b0";
const TAILLIGHT = "#a8322c";

/** [width, height, length, centerY, centerZ] in meters; +Z is the front. */
type PartBox = readonly [number, number, number, number, number];

interface VehicleTypeDefinition {
  id: string;
  length: number;
  width: number;
  wheelRadius: number;
  wheelWidth: number;
  axles: readonly number[];
  parts: readonly { name: string; box: PartBox; color: string }[];
}

const VEHICLE_TYPES: readonly VehicleTypeDefinition[] = [
  {
    id: "car_a",
    length: VEHICLES.carA.lengthMeters,
    width: VEHICLES.carA.widthMeters,
    wheelRadius: MODELS.carA.wheelRadiusMeters,
    wheelWidth: MODELS.carA.wheelWidthMeters,
    axles: MODELS.carA.wheelAxlesZ,
    parts: [
      { name: "body", box: MODELS.carA.parts.body, color: "#c75d4d" },
      { name: "glass", box: MODELS.carA.parts.glass, color: GLASS },
      { name: "roof", box: MODELS.carA.parts.roof, color: "#c75d4d" },
      {
        name: "headlights",
        box: MODELS.carA.parts.headlights,
        color: HEADLIGHT,
      },
      {
        name: "taillights",
        box: MODELS.carA.parts.taillights,
        color: TAILLIGHT,
      },
    ],
  },
  {
    id: "car_b",
    length: VEHICLES.carB.lengthMeters,
    width: VEHICLES.carB.widthMeters,
    wheelRadius: MODELS.carB.wheelRadiusMeters,
    wheelWidth: MODELS.carB.wheelWidthMeters,
    axles: MODELS.carB.wheelAxlesZ,
    parts: [
      { name: "body", box: MODELS.carB.parts.body, color: "#4b8fa8" },
      { name: "glass", box: MODELS.carB.parts.glass, color: GLASS },
      { name: "roof", box: MODELS.carB.parts.roof, color: "#dfe3e0" },
      {
        name: "headlights",
        box: MODELS.carB.parts.headlights,
        color: HEADLIGHT,
      },
      {
        name: "taillights",
        box: MODELS.carB.parts.taillights,
        color: TAILLIGHT,
      },
    ],
  },
  {
    id: "truck",
    length: VEHICLES.truck.lengthMeters,
    width: VEHICLES.truck.widthMeters,
    wheelRadius: MODELS.truck.wheelRadiusMeters,
    wheelWidth: MODELS.truck.wheelWidthMeters,
    axles: MODELS.truck.wheelAxlesZ,
    parts: [
      { name: "chassis", box: MODELS.truck.parts.chassis, color: DARK },
      { name: "cab", box: MODELS.truck.parts.cab, color: "#b9673f" },
      { name: "glass", box: MODELS.truck.parts.glass, color: GLASS },
      { name: "cargo", box: MODELS.truck.parts.cargo, color: "#d8d2c2" },
      { name: "bumper", box: MODELS.truck.parts.bumper, color: DARK },
      {
        name: "headlights",
        box: MODELS.truck.parts.headlights,
        color: HEADLIGHT,
      },
      {
        name: "taillights",
        box: MODELS.truck.parts.taillights,
        color: TAILLIGHT,
      },
    ],
  },
  {
    id: "bus",
    length: VEHICLES.bus.lengthMeters,
    width: VEHICLES.bus.widthMeters,
    wheelRadius: MODELS.bus.wheelRadiusMeters,
    wheelWidth: MODELS.bus.wheelWidthMeters,
    axles: MODELS.bus.wheelAxlesZ,
    parts: [
      { name: "body", box: MODELS.bus.parts.body, color: "#d0b64e" },
      { name: "glass", box: MODELS.bus.parts.glass, color: GLASS },
      { name: "roof", box: MODELS.bus.parts.roof, color: "#e6dfc8" },
      { name: "roof-unit", box: MODELS.bus.parts.roofUnit, color: "#a9adb0" },
      {
        name: "headlights",
        box: MODELS.bus.parts.headlights,
        color: HEADLIGHT,
      },
      {
        name: "taillights",
        box: MODELS.bus.parts.taillights,
        color: TAILLIGHT,
      },
    ],
  },
];

/** Parked-only liveries; traffic frames index `VEHICLE_TYPES` and never use them. */
const PARKED_VARIANTS: readonly VehicleTypeDefinition[] = [
  ["truck_b", "#466c86", "#c4ccd8"],
  ["truck_c", "#586c42", "#c0a385"],
].map(([id, cab, cargo]) => {
  const truck = VEHICLE_TYPES.find((type) => type.id === "truck")!;
  return {
    ...truck,
    id: id!,
    parts: truck.parts.map((part) =>
      part.name === "cab"
        ? { ...part, color: cab! }
        : part.name === "cargo"
          ? { ...part, color: cargo! }
          : part,
    ),
  };
});

interface InstanceBatch {
  mesh: Mesh;
  matrices: Float32Array;
  count: number;
  basePosition: Vector3;
}

interface VehicleTypeBatches {
  model: InstanceBatch;
  rect: InstanceBatch;
}

export type VehicleFrame = VehicleFrameMessage;

function paint(mesh: Mesh, hex: string): void {
  const color = Color3.FromHexString(hex);
  const vertexCount = mesh.getTotalVertices();
  const colors = new Float32Array(vertexCount * 4);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    colors.set([color.r, color.g, color.b, 1], vertex * 4);
  }
  mesh.setVerticesData(VertexBuffer.ColorKind, colors);
}

function createVehicleMaterial(scene: Scene, name: string): StandardMaterial {
  const material = new StandardMaterial(`${name}-material`, scene);
  material.specularColor = Color3.Black();
  material.linkEmissiveWithDiffuse = true;
  material.emissiveColor.setAll(VEHICLE_RENDER.diffuseFill);
  return material;
}

function createModel(
  scene: Scene,
  type: VehicleTypeDefinition,
): { mesh: Mesh; material: StandardMaterial } {
  const name = `vehicle-${type.id}-model`;
  const material = createVehicleMaterial(scene, name);
  const parts: Mesh[] = type.parts.map(({ name: part, box, color }) => {
    const [width, height, depth, y, z] = box;
    const mesh = MeshBuilder.CreateBox(
      `${name}-${part}`,
      { width, height, depth },
      scene,
    );
    mesh.position.set(0, y, z);
    paint(mesh, color);
    return mesh;
  });
  for (const x of [-type.width / 2, type.width / 2]) {
    for (const z of type.axles) {
      const wheel = MeshBuilder.CreateCylinder(
        `${name}-wheel-${x}-${z}`,
        {
          diameter: type.wheelRadius * 2,
          height: type.wheelWidth,
          tessellation: VEHICLE_RENDER.wheelTessellation,
        },
        scene,
      );
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(x, type.wheelRadius, z);
      paint(wheel, DARK);
      parts.push(wheel);
    }
  }
  const mesh = Mesh.MergeMeshes(parts, true, true, undefined, false, false);
  if (!mesh) throw new Error("Unable to create a vehicle model.");
  mesh.name = name;
  mesh.material = material;
  mesh.isPickable = false;
  mesh.setEnabled(false);
  return { mesh, material };
}

/** Disabled template of a vehicle model by id (`car_a`, `car_b`, `truck`, `truck_b`, `truck_c`, `bus`); +Z is the front. */
export function createVehicleModel(
  scene: Scene,
  id: string,
  simplified = false,
): Mesh {
  const type = [...VEHICLE_TYPES, ...PARKED_VARIANTS].find(
    (candidate) => candidate.id === id,
  );
  if (!type) throw new Error(`Unknown vehicle model: ${id}`);
  const model = createModel(scene, type);
  if (!simplified) return model.mesh;
  const color = averageVehicleColor(model.mesh);
  model.mesh.dispose(false, true);
  const rect = createRect(scene, type, color).mesh;
  rect.bakeCurrentTransformIntoVertices();
  rect.position.setAll(0);
  return rect;
}

/**
 * Area-weighted vertex color of the faces a tilted top-down camera can see
 * (downward-facing faces are ignored).
 */
export function averageVehicleColor(mesh: Mesh): Color3 {
  const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
  const normals = mesh.getVerticesData(VertexBuffer.NormalKind);
  const colors = mesh.getVerticesData(VertexBuffer.ColorKind);
  const indices = mesh.getIndices();
  if (!positions || !normals || !colors || !indices) {
    throw new Error("Vehicle model has no vertex colors.");
  }
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const ab = new Vector3();
  const ac = new Vector3();
  const cross = new Vector3();
  let red = 0;
  let green = 0;
  let blue = 0;
  let total = 0;
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const triangle = [
      indices[index]!,
      indices[index + 1]!,
      indices[index + 2]!,
    ];
    Vector3.FromArrayToRef(positions, triangle[0]! * 3, a);
    Vector3.FromArrayToRef(positions, triangle[1]! * 3, b);
    Vector3.FromArrayToRef(positions, triangle[2]! * 3, c);
    b.subtractToRef(a, ab);
    c.subtractToRef(a, ac);
    Vector3.CrossToRef(ab, ac, cross);
    const doubleArea = cross.length();
    const normalY =
      normals[triangle[0]! * 3 + 1]! +
      normals[triangle[1]! * 3 + 1]! +
      normals[triangle[2]! * 3 + 1]!;
    if (doubleArea === 0 || normalY < 0) continue;
    const weight = doubleArea / 6;
    for (const vertex of triangle) {
      red += colors[vertex * 4]! * weight;
      green += colors[vertex * 4 + 1]! * weight;
      blue += colors[vertex * 4 + 2]! * weight;
    }
    total += weight * 3;
  }
  if (total === 0) throw new Error("Vehicle model has no visible surface.");
  return new Color3(red / total, green / total, blue / total);
}

function createRect(
  scene: Scene,
  type: VehicleTypeDefinition,
  color: Color3,
): { mesh: Mesh; material: StandardMaterial } {
  const name = `vehicle-${type.id}-rect`;
  const mesh = MeshBuilder.CreateGround(
    name,
    { width: type.width, height: type.length },
    scene,
  );
  mesh.position.y = VEHICLE_RENDER.rectHeightMeters;
  const material = createVehicleMaterial(scene, name);
  material.diffuseColor = Color3.Lerp(
    color,
    Color3.White(),
    VEHICLE_RENDER.rectColorLightenFraction,
  );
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
  private rectOnly = false;
  private sparseUpdates = false;
  private lastLayoutAt = -Infinity;
  private frameValues = new Float64Array(0);
  private frameCount = 0;
  private frameShiftX = 0;
  private frameShiftZ = 0;
  private readonly target = new Vector3();
  private readonly scale = new Vector3(1, 1, 1);
  private readonly rotation = new Quaternion();
  private readonly translation = new Vector3();
  private readonly matrix = new Matrix();

  constructor(scene: Scene) {
    this.batches = VEHICLE_TYPES.map((type) => {
      const model = createModel(scene, type);
      const rect = createRect(scene, type, averageVehicleColor(model.mesh));
      const modelBatch = cloneBatch(model.mesh, `vehicles-${type.id}-model`);
      const rectBatch = cloneBatch(rect.mesh, `vehicles-${type.id}-rect`);
      this.templates.push(model.mesh, rect.mesh);
      this.materials.push(model.material, rect.material);
      return { model: modelBatch, rect: rectBatch };
    });
  }

  get drawCallCount(): number {
    return this.batches.reduce(
      (count, batch) =>
        count + Number(batch.model.count > 0) + Number(batch.rect.count > 0),
      0,
    );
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
    for (const batch of this.batches) {
      for (const instance of [batch.model, batch.rect]) {
        instance.mesh.position.x += shiftX;
        instance.mesh.position.z += shiftZ;
      }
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
        type >= this.batches.length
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
    this.frameShiftX = 0;
    this.frameShiftZ = 0;
    this.target.copyFrom(cameraTarget);
    this.layout();
    this.lastLayoutAt = now;
    return true;
  }

  dispose(): void {
    for (const batch of this.batches) {
      batch.model.mesh.dispose(false, false);
      batch.rect.mesh.dispose(false, false);
    }
    for (const template of this.templates) template.dispose(false, false);
    for (const material of this.materials) material.dispose();
  }

  private layout(): void {
    const values = this.frameValues;
    const count = this.frameCount;
    const counts = this.batches.map(() => [0, 0]);
    if (this.lods.length < count) this.lods = new Int8Array(count);
    const modelDistance = VEHICLE_RENDER.modelLodDistanceMeters;
    const cullDistance = VEHICLE_RENDER.cullDistanceMeters;
    for (let vehicle = 0; vehicle < count; vehicle += 1) {
      const offset = vehicle * COMPONENTS_PER_VEHICLE;
      const distance = Math.hypot(
        values[offset]! - this.target.x,
        values[offset + 1]! - this.target.y,
        values[offset + 2]! - this.target.z,
      );
      const lod =
        distance > cullDistance
          ? -1
          : !this.rectOnly && distance <= modelDistance
            ? 0
            : 1;
      this.lods[vehicle] = lod;
      if (lod >= 0) counts[values[offset + 5]!]![lod] += 1;
    }

    for (let type = 0; type < this.batches.length; type += 1) {
      const group = this.batches[type]!;
      this.updateBatch(group.model, counts[type]![0]!);
      this.updateBatch(group.rect, counts[type]![1]!);
    }

    const written = this.batches.map(() => [0, 0]);
    for (let vehicle = 0; vehicle < count; vehicle += 1) {
      const lod = this.lods[vehicle]!;
      if (lod < 0) continue;
      const offset = vehicle * COMPONENTS_PER_VEHICLE;
      const yaw = values[offset + 3]!;
      const pitch = values[offset + 4]!;
      const type = values[offset + 5]!;
      const batch = this.batches[type]![lod === 0 ? "model" : "rect"];
      const instanceIndex = written[type]![lod]!;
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
      written[type]![lod] = instanceIndex + 1;
    }

    for (const group of this.batches) {
      for (const batch of [group.model, group.rect]) {
        if (batch.count === 0) continue;
        batch.mesh.thinInstanceBufferUpdated("matrix");
        batch.mesh.thinInstanceRefreshBoundingInfo(true);
      }
    }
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
    }
    batch.mesh.thinInstanceCount = count;
  }
}
