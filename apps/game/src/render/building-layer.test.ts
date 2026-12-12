import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { expect, it } from "vitest";
import { LotPropTemplates, placeLotProps } from "./building-assets";
import { buildingLod } from "./building-layer";

it("keeps the simplified building at far zoom and preserves zoom hysteresis", () => {
  const { simplifiedViewHeightMeters, lodHysteresisFraction } =
    GAME_CONSTANTS.building;
  const release = simplifiedViewHeightMeters * (1 - lodHysteresisFraction);
  const far = GAME_CONSTANTS.grid.metersPerSimulationRegionEdge;
  expect(buildingLod(far, 0)).toBe(1);
  expect(buildingLod(far, 1)).toBe(1);
  expect(buildingLod(simplifiedViewHeightMeters, 0)).toBe(1);
  expect(buildingLod(simplifiedViewHeightMeters - 1, 0)).toBe(0);
  expect(buildingLod(release, 1)).toBe(1);
  expect(buildingLod(release - 1, 1)).toBe(0);
});

it("batches lot props by model and simplifies geometry without moving stalls", () => {
  const engine = new NullEngine();
  try {
    const scene = new Scene(engine);
    const place = (simple: boolean) =>
      placeLotProps(
        new LotPropTemplates(scene, simple),
        {
          trees: [
            { id: "a", pos_px: [0, 1, 0] },
            { id: "b", pos_px: [8, 1, 0] },
          ],
          vehicles: [
            { model: "car_a", pos_px: [0, 1, 8], heading: "n" },
            { model: "car_a", pos_px: [8, 1, 8], heading: "e" },
          ],
        },
        (point) => Vector3.FromArray(point),
        (side) => (side === "n" ? 0 : Math.PI / 2),
        null,
        "school",
      );
    const full = place(false);
    const simple = place(true);
    expect(simple.map((mesh) => mesh.thinInstanceCount)).toEqual([2, 2]);
    for (const [i, mesh] of simple.entries()) {
      expect(mesh.getTotalIndices()).toBeLessThan(full[i].getTotalIndices());
      expect(
        mesh.thinInstanceGetWorldMatrices().map((m) => m.asArray()),
      ).toEqual(full[i].thinInstanceGetWorldMatrices().map((m) => m.asArray()));
    }
  } finally {
    engine.dispose();
  }
});
