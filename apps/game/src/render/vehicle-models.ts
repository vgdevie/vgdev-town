/** Vehicle shape catalog, stable per-id shape and paint choice, mesh and material builders. */
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";

const VEHICLE_RENDER = GAME_CONSTANTS.traffic.vehicleRender;
const MODELS = VEHICLE_RENDER.models;
const PAINTS = VEHICLE_RENDER.paints;
const VEHICLES = GAME_CONSTANTS.traffic.vehicles;
const GLASS = "#26333d";
const DARK = "#2a2a2c";
const HEADLIGHT = "#f2e6b0";
const TAILLIGHT = "#a8322c";

/** Vertex alpha marks which instance color a part takes; 1 keeps its own color. */
const PAINT_SLOT = 0.5;
const CAB_SLOT = 0.25;

export const PAINT_ATTRIBUTE = "vehiclePaint";
export const CAB_ATTRIBUTE = "vehicleCab";

/** [width, height, length, centerY, centerZ, centerX?] in meters; +Z is the front. */
type PartBox = readonly number[];

/** A fixed hex color, or a shade of the body paint or cab color. */
type PartColor = string | { slot: "paint" | "cab"; shade: number };

interface VehiclePart {
  name: string;
  box: PartBox;
  color: PartColor;
}

type Palette = Record<
  string,
  { rgb: readonly [number, number, number]; weight: number }
>;

export interface VehicleShape {
  id: string;
  length: number;
  width: number;
  wheelRadius: number;
  wheelWidth: number;
  axles: readonly number[];
  parts: readonly VehiclePart[];
  paints: Palette;
  cabs: Palette | null;
}

export interface VehiclePaint {
  paint: Color3;
  cab: Color3;
}

const paint = (shade = 1): PartColor => ({ slot: "paint", shade });
const cab = (shade = 1): PartColor => ({ slot: "cab", shade });

const lights = (parts: {
  headlights: PartBox;
  taillights: PartBox;
}): VehiclePart[] => [
  { name: "headlights", box: parts.headlights, color: HEADLIGHT },
  { name: "taillights", box: parts.taillights, color: TAILLIGHT },
];

function ribs(
  model: {
    ribs: { box: readonly number[]; centersZ: readonly number[] };
  },
  shade: number,
): VehiclePart[] {
  const [width, height, length, y] = model.ribs.box;
  return model.ribs.centersZ.map((z, index) => ({
    name: `rib-${index}`,
    box: [width!, height!, length!, y!, z],
    color: paint(shade),
  }));
}

const truckFront = (parts: {
  chassis: PartBox;
  cab: PartBox;
  glass: PartBox;
  bumper: PartBox;
  headlights: PartBox;
  taillights: PartBox;
}): VehiclePart[] => [
  { name: "chassis", box: parts.chassis, color: DARK },
  { name: "cab", box: parts.cab, color: cab() },
  { name: "glass", box: parts.glass, color: GLASS },
  { name: "bumper", box: parts.bumper, color: DARK },
  ...lights(parts),
];

function shape(
  id: string,
  type: { lengthMeters: number; widthMeters: number },
  model: {
    wheelRadiusMeters: number;
    wheelWidthMeters: number;
    wheelAxlesZ: readonly number[];
  },
  paints: Palette,
  parts: readonly VehiclePart[],
  cabs: Palette | null = null,
): VehicleShape {
  return {
    id,
    length: type.lengthMeters,
    width: type.widthMeters,
    wheelRadius: model.wheelRadiusMeters,
    wheelWidth: model.wheelWidthMeters,
    axles: model.wheelAxlesZ,
    parts,
    paints,
    cabs,
  };
}

function passengerCar(
  id: string,
  type: { lengthMeters: number; widthMeters: number },
  model: (typeof MODELS)["carA" | "carB" | "carHatch"],
): VehicleShape {
  const { parts } = model;
  return shape(id, type, model, PAINTS.car, [
    { name: "body", box: parts.body, color: paint() },
    { name: "glass", box: parts.glass, color: GLASS },
    { name: "roof", box: parts.roof, color: paint() },
    ...lights(parts),
  ]);
}

const wagon = MODELS.carWagon;
const pickup = MODELS.carPickup;
const tent = MODELS.truckTent;
const container = MODELS.truckContainer;

export const VEHICLE_SHAPES: readonly VehicleShape[] = [
  passengerCar("car_a", VEHICLES.carA, MODELS.carA),
  passengerCar("car_hatch", VEHICLES.carA, MODELS.carHatch),
  passengerCar("car_b", VEHICLES.carB, MODELS.carB),
  shape("car_wagon", VEHICLES.carB, wagon, PAINTS.car, [
    { name: "body", box: wagon.parts.body, color: paint() },
    { name: "glass", box: wagon.parts.glass, color: GLASS },
    { name: "roof", box: wagon.parts.roof, color: paint() },
    { name: "rails", box: wagon.parts.rails, color: DARK },
    ...lights(wagon.parts),
  ]),
  shape("car_pickup", VEHICLES.carB, pickup, PAINTS.car, [
    { name: "body", box: pickup.parts.body, color: paint() },
    { name: "glass", box: pickup.parts.glass, color: GLASS },
    { name: "roof", box: pickup.parts.roof, color: paint() },
    { name: "bed-floor", box: pickup.parts.bedFloor, color: DARK },
    { name: "bed-left", box: pickup.parts.bedLeft, color: paint() },
    { name: "bed-right", box: pickup.parts.bedRight, color: paint() },
    { name: "tailgate", box: pickup.parts.tailgate, color: paint(0.85) },
    ...lights(pickup.parts),
  ]),
  shape(
    "truck",
    VEHICLES.truck,
    MODELS.truck,
    PAINTS.truckBox,
    [
      ...truckFront(MODELS.truck.parts),
      { name: "cargo", box: MODELS.truck.parts.cargo, color: paint() },
    ],
    PAINTS.truckCab,
  ),
  shape(
    "truck_tent",
    VEHICLES.truck,
    tent,
    PAINTS.truckTent,
    [
      ...truckFront(tent.parts),
      { name: "tent", box: tent.parts.tent, color: paint() },
      { name: "tent-top", box: tent.parts.tentTop, color: paint(0.9) },
      ...ribs(tent, 0.7),
    ],
    PAINTS.truckCab,
  ),
  shape(
    "truck_container",
    VEHICLES.truck,
    container,
    PAINTS.truckContainer,
    [
      ...truckFront(container.parts),
      { name: "container", box: container.parts.container, color: paint() },
      { name: "doors", box: container.parts.doors, color: paint(0.6) },
      ...ribs(container, 0.75),
    ],
    PAINTS.truckCab,
  ),
  shape("bus", VEHICLES.bus, MODELS.bus, PAINTS.bus, [
    { name: "body", box: MODELS.bus.parts.body, color: paint() },
    { name: "glass", box: MODELS.bus.parts.glass, color: GLASS },
    { name: "roof", box: MODELS.bus.parts.roof, color: "#e6dfc8" },
    { name: "roof-unit", box: MODELS.bus.parts.roofUnit, color: "#a9adb0" },
    ...lights(MODELS.bus.parts),
  ]),
];

const shapeIndexById = new Map(
  VEHICLE_SHAPES.map((candidate, index) => [candidate.id, index]),
);

export function vehicleShapeIndex(id: string): number {
  const index = shapeIndexById.get(id);
  if (index === undefined) throw new Error(`Unknown vehicle model: ${id}`);
  return index;
}

/** Integer hash that decorrelates sequential vehicle ids. */
function mix(value: number): number {
  let hash = value >>> 0;
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return (hash ^ (hash >>> 16)) >>> 0;
}

interface Weighted<T> {
  values: readonly T[];
  thresholds: readonly number[];
}

function weighted<T>(entries: readonly (readonly [T, number])[]): Weighted<T> {
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let sum = 0;
  return {
    values: entries.map(([value]) => value),
    thresholds: entries.map(([, weight]) => (sum += weight) / total),
  };
}

function pick<T>({ values, thresholds }: Weighted<T>, hash: number): T {
  const sample = hash / 0x100000000;
  let index = 0;
  while (index < values.length - 1 && sample >= thresholds[index]!) index += 1;
  return values[index]!;
}

const toColors = (palette: Palette) =>
  weighted(
    Object.values(palette).map(
      ({ rgb: [r, g, b], weight }) =>
        [Color3.FromInts(r, g, b), weight] as const,
    ),
  );

const shapeColors = VEHICLE_SHAPES.map(({ paints, cabs }) => ({
  paints: toColors(paints),
  cabs: cabs ? toColors(cabs) : null,
}));

const trafficShapes = [
  VEHICLE_RENDER.shapes.carA,
  VEHICLE_RENDER.shapes.carB,
  VEHICLE_RENDER.shapes.truck,
  VEHICLE_RENDER.shapes.bus,
].map((shares) =>
  weighted(
    Object.entries(shares).map(
      ([id, weight]) => [vehicleShapeIndex(id), weight as number] as const,
    ),
  ),
);

export const TRAFFIC_TYPE_COUNT = trafficShapes.length;

/** Stable visual shape of a traffic vehicle of the given simulation type. */
export function trafficShapeIndex(type: number, seed: number): number {
  return pick(trafficShapes[type]!, mix(seed));
}

/** Stable colors of one vehicle; the returned objects are shared, do not mutate. */
export function vehiclePaint(shapeIndex: number, seed: number): VehiclePaint {
  const { paints, cabs } = shapeColors[shapeIndex]!;
  const color = pick(paints, mix(seed ^ 0x9e3779b9));
  return {
    paint: color,
    cab: cabs ? pick(cabs, mix(seed ^ 0x7f4a7c15)) : color,
  };
}

class VehiclePaintPlugin extends MaterialPluginBase {
  constructor(material: StandardMaterial) {
    super(material, "vehicle-paint", 200, {}, true, true);
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override getAttributes(attributes: string[]): void {
    attributes.push(PAINT_ATTRIBUTE, CAB_ATTRIBUTE);
  }

  override getCustomCode(type: string, language: ShaderLanguage) {
    if (type !== "vertex") return null;
    if (language === ShaderLanguage.WGSL) {
      return {
        CUSTOM_VERTEX_DEFINITIONS: `attribute ${PAINT_ATTRIBUTE}: vec3f;
attribute ${CAB_ATTRIBUTE}: vec3f;\n`,
        CUSTOM_VERTEX_MAIN_END: `if (vertexInputs.color.a < 0.75) {
vertexOutputs.vColor = vec4f(vertexInputs.color.rgb * select(vertexInputs.${CAB_ATTRIBUTE}, vertexInputs.${PAINT_ATTRIBUTE}, vertexInputs.color.a > 0.375), 1.0);
}\n`,
      };
    }
    return {
      CUSTOM_VERTEX_DEFINITIONS: `attribute vec3 ${PAINT_ATTRIBUTE};
attribute vec3 ${CAB_ATTRIBUTE};\n`,
      CUSTOM_VERTEX_MAIN_END: `if (color.a < 0.75) {
vColor = vec4(color.rgb * (color.a > 0.375 ? ${PAINT_ATTRIBUTE} : ${CAB_ATTRIBUTE}), 1.0);
}\n`,
    };
  }
}

export function createVehicleMaterial(
  scene: Scene,
  name: string,
): StandardMaterial {
  const material = new StandardMaterial(`${name}-material`, scene);
  material.specularColor = Color3.Black();
  material.linkEmissiveWithDiffuse = true;
  material.emissiveColor.setAll(VEHICLE_RENDER.diffuseFill);
  return material;
}

function paintMesh(mesh: Mesh, color: Color3, alpha: number): void {
  const vertexCount = mesh.getTotalVertices();
  const colors = new Float32Array(vertexCount * 4);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    colors.set([color.r, color.g, color.b, alpha], vertex * 4);
  }
  mesh.setVerticesData(VertexBuffer.ColorKind, colors);
}

function paintPart(
  mesh: Mesh,
  color: PartColor,
  baked: VehiclePaint | null,
): void {
  if (typeof color === "string") {
    paintMesh(mesh, Color3.FromHexString(color), 1);
  } else if (baked) {
    paintMesh(mesh, baked[color.slot].scale(color.shade), 1);
  } else {
    paintMesh(
      mesh,
      new Color3(color.shade, color.shade, color.shade),
      color.slot === "paint" ? PAINT_SLOT : CAB_SLOT,
    );
  }
}

/**
 * Merged disabled mesh of a shape. With `baked` colors it renders on its own;
 * without, it takes per-instance `vehiclePaint` and `vehicleCab` attributes.
 */
export function createShapeModel(
  scene: Scene,
  definition: VehicleShape,
  baked: VehiclePaint | null,
): { mesh: Mesh; material: StandardMaterial } {
  const name = `vehicle-${definition.id}-model`;
  const material = createVehicleMaterial(scene, name);
  if (!baked) new VehiclePaintPlugin(material);
  const parts: Mesh[] = definition.parts.map(({ name: part, box, color }) => {
    const [width, height, depth, y, z, x = 0] = box;
    const mesh = MeshBuilder.CreateBox(
      `${name}-${part}`,
      { width: width!, height: height!, depth: depth! },
      scene,
    );
    mesh.position.set(x, y!, z!);
    paintPart(mesh, color, baked);
    return mesh;
  });
  for (const x of [-definition.width / 2, definition.width / 2]) {
    for (const z of definition.axles) {
      const wheel = MeshBuilder.CreateCylinder(
        `${name}-wheel-${x}-${z}`,
        {
          diameter: definition.wheelRadius * 2,
          height: definition.wheelWidth,
          tessellation: VEHICLE_RENDER.wheelTessellation,
        },
        scene,
      );
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(x, definition.wheelRadius, z);
      paintPart(wheel, DARK, baked);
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

interface ColorTerms {
  fixed: Color3;
  paint: Color3;
  cab: Color3;
}

const colorTerms: (ColorTerms | undefined)[] = [];

/** The average color is linear in paint and cab, so three probes describe it. */
function shapeColorTerms(scene: Scene, shapeIndex: number): ColorTerms {
  const cached = colorTerms[shapeIndex];
  if (cached) return cached;
  const probe = (paintColor: Color3, cabColor: Color3) => {
    const { mesh, material } = createShapeModel(
      scene,
      VEHICLE_SHAPES[shapeIndex]!,
      { paint: paintColor, cab: cabColor },
    );
    const color = averageVehicleColor(mesh);
    mesh.dispose();
    material.dispose();
    return color;
  };
  const black = Color3.Black();
  const white = Color3.White();
  const fixed = probe(black, black);
  return (colorTerms[shapeIndex] = {
    fixed,
    paint: probe(white, black).subtract(fixed),
    cab: probe(black, white).subtract(fixed),
  });
}

/** Lightened average color of a painted shape, used by flat far LODs. */
export function vehicleRectColorToRef(
  scene: Scene,
  shapeIndex: number,
  colors: VehiclePaint,
  result: Float32Array,
  offset: number,
): void {
  const terms = shapeColorTerms(scene, shapeIndex);
  const lift = VEHICLE_RENDER.rectColorLightenFraction;
  for (const [index, channel] of (["r", "g", "b"] as const).entries()) {
    const average =
      terms.fixed[channel] +
      terms.paint[channel] * colors.paint[channel] +
      terms.cab[channel] * colors.cab[channel];
    result[offset + index] = average + (1 - average) * lift;
  }
  result[offset + 3] = 1;
}

/** Disabled white flat rectangle; instance colors tint it. */
export function createVehicleRect(
  scene: Scene,
  name: string,
  width: number,
  length: number,
): { mesh: Mesh; material: StandardMaterial } {
  const mesh = MeshBuilder.CreateGround(name, { width, height: length }, scene);
  mesh.position.y = VEHICLE_RENDER.rectHeightMeters;
  const material = createVehicleMaterial(scene, name);
  mesh.material = material;
  mesh.isPickable = false;
  mesh.setEnabled(false);
  return { mesh, material };
}

/**
 * Disabled template of a vehicle model by shape id with colors chosen by
 * `seed`; +Z is the front. `simplified` returns the flat far rectangle.
 */
export function createVehicleModel(
  scene: Scene,
  id: string,
  simplified = false,
  seed = 0,
): Mesh {
  const index = vehicleShapeIndex(id);
  const definition = VEHICLE_SHAPES[index]!;
  const colors = vehiclePaint(index, seed);
  if (!simplified) return createShapeModel(scene, definition, colors).mesh;
  const { mesh, material } = createVehicleRect(
    scene,
    `vehicle-${id}-rect`,
    definition.width,
    definition.length,
  );
  const rgba = new Float32Array(4);
  vehicleRectColorToRef(scene, index, colors, rgba, 0);
  material.diffuseColor = Color3.FromArray(rgba);
  mesh.bakeCurrentTransformIntoVertices();
  return mesh;
}
