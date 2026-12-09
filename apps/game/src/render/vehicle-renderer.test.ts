import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { afterEach, expect, it } from "vitest";
import { VehicleRenderer } from "./vehicle-renderer";

const engines: NullEngine[] = [];
const vehicleIds = ["car_a", "car_b", "truck", "bus"] as const;

function frame(entries: readonly (readonly number[])[]) {
  const buffer = Float64Array.from(entries.flat()).buffer;
  return {
    t: "vehicles.frame" as const,
    tick: 1,
    count: entries.length,
    buffer,
  };
}

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
});

it("batches four vehicle types into model and box LODs within eight draws", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const renderer = new VehicleRenderer(scene);
  try {
    const entries = [
      [5, 0, 6, 0, 0],
      [10, 0, 0, 0, 1],
      [20, 0, 0, 0, 2],
      [30, 0, 0, 0, 3],
      [400, 0, 0, 0, 0],
      [410, 0, 0, 0, 1],
      [420, 0, 0, 0, 2],
      [430, 0, 0, 0, 3],
      [700, 0, 0, 0, 0],
    ];
    renderer.update(frame(entries), Vector3.Zero());

    expect(renderer.drawCallCount).toBe(8);
    for (const id of vehicleIds) {
      const model = scene.getMeshByName(`vehicle-${id}-model`);
      const modelBatch = scene.getMeshByName(`vehicles-${id}-model`);
      const boxBatch = scene.getMeshByName(`vehicles-${id}-box`);
      expect(model?.getTotalIndices()).toBeGreaterThanOrEqual(300);
      expect(model?.getTotalIndices()).toBeLessThanOrEqual(900);
      expect(modelBatch).toBeInstanceOf(Mesh);
      expect(boxBatch).toBeInstanceOf(Mesh);
      if (!(modelBatch instanceof Mesh) || !(boxBatch instanceof Mesh)) {
        throw new Error("Vehicle instance meshes were not created.");
      }
      expect(modelBatch.thinInstanceCount).toBe(1);
      expect(boxBatch.thinInstanceCount).toBe(1);
      expect(boxBatch.position.y).toBe(
        GAME_CONSTANTS.traffic.vehicleRender.boxCenterHeightMeters,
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

it("rebases existing vehicles until the next origin-relative frame arrives", () => {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const renderer = new VehicleRenderer(scene);
  try {
    renderer.update(frame([[10, 0, 20, 0, 0]]), new Vector3(10, 0, 20));
    const model = scene.getMeshByName("vehicles-car_a-model");
    expect(model?.position.asArray()).toEqual([0, 0, 0]);

    renderer.setOrigin(160, -160);
    expect(model?.position.asArray()).toEqual([-160, 0, 160]);

    renderer.update(frame([[-150, 0, 180, 0, 0]]), new Vector3(-150, 0, 180));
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
          buffer: new ArrayBuffer(0),
        },
        Vector3.Zero(),
      ),
    ).toThrow("Vehicle frame buffer has an invalid length.");
    expect(() =>
      renderer.update(frame([[0, 0, 0, 0, 4]]), Vector3.Zero()),
    ).toThrow("Vehicle frame contains an invalid entry.");
  } finally {
    renderer.dispose();
    scene.dispose();
  }
});
