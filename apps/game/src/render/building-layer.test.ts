import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { expect, it } from "vitest";
import { LotPropTemplates, placeLotProps } from "./building-assets";
import { buildingLod } from "./building-layer";

it("switches between detailed and simplified LOD with hysteresis", () => {
  const { lodViewHeightMeters, lodHysteresisFraction } =
    GAME_CONSTANTS.building;
  const release = lodViewHeightMeters * (1 - lodHysteresisFraction);
  expect(buildingLod(lodViewHeightMeters - 1, 0)).toBe(0);
  expect(buildingLod(lodViewHeightMeters, 0)).toBe(1);
  expect(buildingLod(release, 1)).toBe(1);
  expect(buildingLod(release - 1, 1)).toBe(0);
  expect(buildingLod(lodViewHeightMeters * 100, 1)).toBe(1);
});

it("simplifies lot trees and parked cars without moving their origins", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const fullTemplates = new LotPropTemplates(scene);
  const simpleTemplates = new LotPropTemplates(scene, true);
  try {
    const place = (templates: LotPropTemplates) =>
      placeLotProps(
        templates,
        {
          trees: [{ id: "tree", pos_px: [2, 1, 3] }],
          vehicles: [{ model: "car_a", pos_px: [4, 1, 6], heading: "e" }],
        },
        (point) => Vector3.FromArray(point),
        () => Math.PI / 2,
        null,
        "lot",
      );
    const full = place(fullTemplates);
    const simple = place(simpleTemplates);
    expect(simple).toHaveLength(full.length);
    for (const [index, mesh] of simple.entries()) {
      expect(mesh.getTotalIndices()).toBeLessThan(
        full[index].getTotalIndices(),
      );
      expect(mesh.position.asArray()).toEqual(full[index].position.asArray());
      expect(mesh.rotation.asArray()).toEqual(full[index].rotation.asArray());
    }
  } finally {
    fullTemplates.dispose();
    simpleTemplates.dispose();
    scene.dispose();
    engine.dispose();
  }
});
