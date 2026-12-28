import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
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

const engines: NullEngine[] = [];
const vehicleIds = ["car_a", "car_b", "truck", "bus"] as const;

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
    for (const id of vehicleIds) {
      const model = scene.getMeshByName(`vehicle-${id}-model`);
      const modelBatch = scene.getMeshByName(`vehicles-${id}-model`);
      const rectBatch = scene.getMeshByName(`vehicles-${id}-rect`);
      expect(model?.getTotalIndices()).toBeGreaterThanOrEqual(300);
      expect(model?.getTotalIndices()).toBeLessThanOrEqual(900);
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
    const carAModel = scene.getMeshByName("vehicles-car_a-model");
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

it("draws every vehicle as a rectangle once the camera zooms out", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const renderer = new VehicleRenderer(scene);
  const { rectLodViewHeightMeters, lodHysteresisFraction } =
    GAME_CONSTANTS.traffic.vehicleRender;
  const counts = () =>
    ["model", "rect"].map(
      (lod) =>
        (scene.getMeshByName(`vehicles-truck-${lod}`) as Mesh)
          .thinInstanceCount,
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
    const model = scene.getMeshByName("vehicles-truck-model") as Mesh;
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
    expect(forwardY("vehicles-car_a-model", 0)).toBeCloseTo(Math.sin(slope));
    expect(forwardY("vehicles-car_b-model", 0)).toBeCloseTo(-Math.sin(slope));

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

it("lightens each rectangle's model color without losing the different vehicle colors", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const renderer = new VehicleRenderer(scene);
  try {
    const colors = vehicleIds.map((id) => {
      const model = scene.getMeshByName(`vehicle-${id}-model`) as Mesh;
      const rect = scene.getMeshByName(`vehicle-${id}-rect`);
      const color = averageVehicleColor(model);
      const material = rect?.material;
      if (!(material instanceof StandardMaterial)) {
        throw new Error("Missing vehicle rectangle material.");
      }
      const lightened = material.diffuseColor;
      const base = color.asArray();
      const lift = lightened.asArray().map((channel, index) => {
        expect(channel).toBeGreaterThan(base[index]!);
        expect(channel).toBeLessThan(1);
        return (channel - base[index]!) / (1 - base[index]!);
      });
      expect(lift[0]).toBeCloseTo(lift[1]!);
      expect(lift[0]).toBeCloseTo(lift[2]!);
      return lightened.toHexString();
    });
    expect(new Set(colors).size).toBe(vehicleIds.length);

    const heights = vehicleIds.map(
      (id) =>
        scene.getMeshByName(`vehicle-${id}-model`)!.getBoundingInfo()
          .boundingBox.maximum.y,
    );
    expect(heights[1]!).toBeGreaterThan(heights[0]!);
    expect(Math.min(heights[2]!, heights[3]!)).toBeGreaterThan(
      1.5 * heights[1]!,
    );
  } finally {
    renderer.dispose();
    scene.dispose();
  }
});

it("rebases existing vehicles until the next origin-relative frame arrives", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const renderer = new VehicleRenderer(scene);
  try {
    renderer.update(frame([[10, 0, 20, 0, 0, 0]]), new Vector3(10, 0, 20));
    const model = scene.getMeshByName("vehicles-car_a-model");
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

it("builds parked-only truck liveries with the truck's shape", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const truck = createVehicleModel(scene, "truck");
  const colors = new Set([averageVehicleColor(truck).toHexString()]);
  for (const id of ["truck_b", "truck_c"]) {
    const variant = createVehicleModel(scene, id);
    expect(variant.getTotalIndices()).toBe(truck.getTotalIndices());
    colors.add(averageVehicleColor(variant).toHexString());
  }
  expect(colors.size).toBe(3);
  scene.dispose();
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
