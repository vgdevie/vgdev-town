import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { afterEach, expect, it } from "vitest";
import {
  averageVehicleColor,
  createVehicleModel,
  VehicleRenderer,
} from "./vehicle-renderer";
import {
  trafficShapeIndex,
  VEHICLE_SHAPES,
  vehiclePaint,
} from "./vehicle-models";

const engines: NullEngine[] = [];
const vehicleIds = ["car_a", "car_b", "truck", "bus"] as const;
/** Model shape drawn for the vehicle at `index` of a test frame. */
const shapeId = (type: number, index = 0) =>
  VEHICLE_SHAPES[trafficShapeIndex(type, index + 1)]!.id;

function frame(entries: readonly (readonly number[])[]) {
  const buffer = Float64Array.from(entries.flat()).buffer;
  return {
    t: "vehicles.frame" as const,
    tick: 1,
    count: entries.length,
    gameTimeSeconds: 0,
    buffer,
    vehicleIds: BigUint64Array.from(
      entries.map((_, index) => BigInt(index + 1)),
    ),
  };
}

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
});

it("batches four vehicle types into model and rectangle LODs within eight draws", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const renderer = new VehicleRenderer(scene);
  try {
    const entries = [
      [5, 0, 6, 0, 0, 0],
      [10, 0, 0, 0, 0, 1],
      [20, 0, 0, 0, 0, 2],
      [30, 0, 0, 0, 0, 3],
      [400, 0, 0, 0, 0, 0],
      [410, 0, 0, 0, 0, 1],
      [420, 0, 0, 0, 0, 2],
      [430, 0, 0, 0, 0, 3],
      [700, 0, 0, 0, 0, 0],
    ];
    renderer.update(frame(entries), Vector3.Zero());

    expect(renderer.drawCallCount).toBe(8);
    for (const [type, id] of vehicleIds.entries()) {
      const shape = shapeId(type, type);
      const model = scene.getMeshByName(`vehicle-${shape}-model`);
      const modelBatch = scene.getMeshByName(`vehicles-${shape}-model`);
      const rectBatch = scene.getMeshByName(`vehicles-${id}-rect`);
      expect(model).toBeInstanceOf(Mesh);
      expect(modelBatch).toBeInstanceOf(Mesh);
      expect(rectBatch).toBeInstanceOf(Mesh);
      if (!(modelBatch instanceof Mesh) || !(rectBatch instanceof Mesh)) {
        throw new Error("Vehicle instance meshes were not created.");
      }
      expect(modelBatch.thinInstanceCount).toBe(1);
      expect(rectBatch.thinInstanceCount).toBe(1);
      expect(rectBatch.getTotalIndices()).toBe(6);
      expect(rectBatch.position.y).toBe(
        GAME_CONSTANTS.traffic.vehicleRender.rectHeightMeters,
      );
    }
    for (const { id } of VEHICLE_SHAPES) {
      const indices = scene
        .getMeshByName(`vehicle-${id}-model`)!
        .getTotalIndices();
      expect(indices, id).toBeGreaterThanOrEqual(300);
      expect(indices, id).toBeLessThanOrEqual(900);
    }
    const carAModel = scene.getMeshByName(`vehicles-${shapeId(0)}-model`);
    if (!(carAModel instanceof Mesh)) {
      throw new Error("Vehicle instance mesh was not created.");
    }
    const position = carAModel
      .thinInstanceGetWorldMatrices()[0]
      ?.getTranslation();
    expect(position?.asArray()).toEqual([5, 0, 6]);

    renderer.update(frame([]), Vector3.Zero());
    expect(renderer.drawCallCount).toBe(0);
  } finally {
    renderer.dispose();
    scene.dispose();
  }
});

it("hides vehicles in the white world and shows them again after it", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const renderer = new VehicleRenderer(scene);
  const batch = () =>
    scene.getMeshByName(`vehicles-${shapeId(2)}-model`) as Mesh;
  try {
    renderer.update(frame([[0, 0, 0, 0, 0, 2]]), Vector3.Zero());
    renderer.setHidden(true);
    renderer.update(frame([[1, 0, 0, 0, 0, 2]]), Vector3.Zero());
    expect(batch().isVisible).toBe(false);
    expect(renderer.drawCallCount).toBe(0);
    renderer.setHidden(false);
    expect(batch().isVisible).toBe(true);
    expect(renderer.drawCallCount).toBe(1);
  } finally {
    renderer.dispose();
    scene.dispose();
  }
});

it("draws every vehicle as a rectangle once the camera zooms out", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const renderer = new VehicleRenderer(scene);
  const { rectLodViewHeightMeters, lodHysteresisFraction } =
    GAME_CONSTANTS.traffic.vehicleRender;
  const truckModel = `vehicles-${shapeId(2)}-model`;
  const counts = () =>
    [truckModel, "vehicles-truck-rect"].map(
      (name) => (scene.getMeshByName(name) as Mesh).thinInstanceCount,
    );
  try {
    renderer.update(frame([[0, 0, 0, 0, 0, 2]]), Vector3.Zero());
    expect(counts()).toEqual([1, 0]);

    renderer.setViewHeight(rectLodViewHeightMeters);
    expect(renderer.rectLodActive).toBe(true);
    expect(counts()).toEqual([0, 1]);

    renderer.setViewHeight(
      rectLodViewHeightMeters * (1 - lodHysteresisFraction / 2),
    );
    expect(counts()).toEqual([0, 1]);

    renderer.setOrigin(160, 0);
    renderer.setViewHeight(
      rectLodViewHeightMeters * (1 - lodHysteresisFraction * 2),
    );
    expect(renderer.rectLodActive).toBe(false);
    expect(counts()).toEqual([1, 0]);
    const model = scene.getMeshByName(truckModel) as Mesh;
    expect(model.thinInstanceGetWorldMatrices()[0]?.getTranslation().x).toBe(
      -160,
    );
    expect(() => renderer.setViewHeight(0)).toThrow(RangeError);
    renderer.setViewHeight(100, 100);
    expect(counts()).toEqual([0, 1]);
    renderer.setViewHeight(100, 200);
    expect(counts()).toEqual([1, 0]);
  } finally {
    renderer.dispose();
    scene.dispose();
  }
});

it("samples far vehicle transforms at most every 100 ms and refreshes after rebasing or zooming in", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const renderer = new VehicleRenderer(scene);
  const target = Vector3.Zero();
  const { sparseUpdateViewHeightMeters: far, lodHysteresisFraction } =
    GAME_CONSTANTS.traffic.vehicleRender;
  const batch = scene.getMeshByName("vehicles-car_a-rect");
  if (!(batch instanceof Mesh)) throw new Error("Missing rectangle batch.");
  const sample = (x: number, now: number) =>
    renderer.update(frame([[x, 0, 0, 0, 0, 0]]), target, now);
  const renderedX = () => batch.getBoundingInfo().boundingBox.center.x;
  try {
    renderer.setViewHeight(far);
    expect(sample(1, 0)).toBe(true);
    expect(sample(2, 99)).toBe(false);
    expect(renderedX()).toBe(1);
    expect(sample(3, 100)).toBe(true);
    expect(renderedX()).toBe(3);

    renderer.setOrigin(GAME_CONSTANTS.grid.metersPerChunkEdge, 0);
    expect(sample(4, 110)).toBe(true);
    expect(batch.position.x).toBe(0);
    expect(renderedX()).toBe(4);
    renderer.setViewHeight(far * (1 - lodHysteresisFraction / 2));
    expect(sample(5, 120)).toBe(false);
    renderer.setViewHeight(far * (1 - lodHysteresisFraction) - 1);
    expect(sample(6, 121)).toBe(true);
    expect(sample(7, 122)).toBe(true);
    expect(renderedX()).toBe(7);
  } finally {
    renderer.dispose();
    scene.dispose();
  }
});

it("tilts models and rectangle LODs to match uphill and downhill lanes", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const renderer = new VehicleRenderer(scene);
  const slope = Math.atan2(
    GAME_CONSTANTS.terrain.heightStepMeters,
    GAME_CONSTANTS.grid.metersPerTile,
  );
  const frameData = frame([
    [0, 0, 0, 0, -slope, 0],
    [10, 0, 0, 0, slope, 1],
  ]);
  const forwardY = (name: string, index: number) => {
    const mesh = scene.getMeshByName(name);
    if (!(mesh instanceof Mesh)) {
      throw new Error(`Missing vehicle instance mesh ${name}.`);
    }
    const matrix = mesh.thinInstanceGetWorldMatrices()[index];
    if (!matrix) throw new Error(`Missing vehicle instance matrix ${index}.`);
    return Vector3.TransformNormal(Vector3.Forward(), matrix).normalize().y;
  };
  try {
    renderer.update(frameData, Vector3.Zero());
    expect(forwardY(`vehicles-${shapeId(0)}-model`, 0)).toBeCloseTo(
      Math.sin(slope),
    );
    expect(forwardY(`vehicles-${shapeId(1, 1)}-model`, 0)).toBeCloseTo(
      -Math.sin(slope),
    );

    renderer.setViewHeight(
      GAME_CONSTANTS.traffic.vehicleRender.rectLodViewHeightMeters,
    );
    expect(forwardY("vehicles-car_a-rect", 0)).toBeCloseTo(Math.sin(slope));
    expect(forwardY("vehicles-car_b-rect", 0)).toBeCloseTo(-Math.sin(slope));
  } finally {
    renderer.dispose();
    scene.dispose();
  }
});

it("tints each rectangle with the lightened color of the model drawn up close", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const renderer = new VehicleRenderer(scene);
  const { rectColorLightenFraction: lift, rectLodViewHeightMeters } =
    GAME_CONSTANTS.traffic.vehicleRender;
  try {
    renderer.setViewHeight(rectLodViewHeightMeters);
    renderer.update(frame([[0, 0, 0, 0, 0, 2]]), Vector3.Zero());
    const rect = scene.getMeshByName("vehicles-truck-rect") as Mesh;
    const { data } = Reflect.get(rect, "_userThinInstanceBuffersStorage") as {
      data: Record<string, Float32Array>;
    };
    const rgba = data["instanceColor"] ?? data["color"]!;
    const model = createVehicleModel(scene, shapeId(2), false, 1);
    const expected = averageVehicleColor(model)
      .asArray()
      .map((channel) => channel + (1 - channel) * lift);
    for (const [index, channel] of expected.entries()) {
      expect(rgba[index]).toBeCloseTo(channel, 4);
    }
  } finally {
    renderer.dispose();
    scene.dispose();
  }
});

it("paints most passenger cars white, black or gray and keeps a vehicle's look", () => {
  const { car } = GAME_CONSTANTS.traffic.vehicleRender.paints;
  const neutral = new Set(
    [car.white, car.black, car.gray, car.silver].map(({ rgb: [r, g, b] }) =>
      Color3.FromInts(r, g, b).toHexString(),
    ),
  );
  const shapes = new Set<string>();
  const colors = new Set<string>();
  let neutralCars = 0;
  const total = 4000;
  for (let id = 1; id <= total; id += 1) {
    const shape = trafficShapeIndex(id % 2, id);
    const color = vehiclePaint(shape, id).paint.toHexString();
    shapes.add(VEHICLE_SHAPES[shape]!.id);
    colors.add(color);
    neutralCars += Number(neutral.has(color));
    expect(trafficShapeIndex(id % 2, id)).toBe(shape);
  }
  expect(neutralCars / total).toBeGreaterThan(0.75);
  expect(neutralCars / total).toBeLessThan(0.85);
  expect(colors.size).toBe(Object.keys(car).length);
  expect(shapes.size).toBe(5);
  expect(
    new Set(
      Array.from(
        { length: 100 },
        (_, id) => VEHICLE_SHAPES[trafficShapeIndex(2, id)]!.id,
      ),
    ),
  ).toEqual(new Set(["truck", "truck_tent", "truck_container"]));
});

it("rebases existing vehicles until the next origin-relative frame arrives", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const renderer = new VehicleRenderer(scene);
  try {
    renderer.update(frame([[10, 0, 20, 0, 0, 0]]), new Vector3(10, 0, 20));
    const model = scene.getMeshByName(`vehicles-${shapeId(0)}-model`);
    expect(model?.position.asArray()).toEqual([0, 0, 0]);

    renderer.setOrigin(160, -160);
    expect(model?.position.asArray()).toEqual([-160, 0, 160]);

    renderer.update(
      frame([[-150, 0, 180, 0, 0, 0]]),
      new Vector3(-150, 0, 180),
    );
    expect(model?.position.asArray()).toEqual([0, 0, 0]);
  } finally {
    renderer.dispose();
    scene.dispose();
  }
});

it("rejects malformed frame data instead of rendering invalid positions", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const renderer = new VehicleRenderer(scene);
  try {
    expect(() =>
      renderer.update(
        {
          t: "vehicles.frame",
          tick: 1,
          count: 1,
          gameTimeSeconds: 0,
          buffer: new ArrayBuffer(0),
          vehicleIds: new BigUint64Array([1n]),
        },
        Vector3.Zero(),
      ),
    ).toThrow("Vehicle frame buffer has an invalid length.");
    expect(() =>
      renderer.update(frame([[0, 0, 0, 0, 0, 4]]), Vector3.Zero()),
    ).toThrow("Vehicle frame contains an invalid entry.");
  } finally {
    renderer.dispose();
    scene.dispose();
  }
});
