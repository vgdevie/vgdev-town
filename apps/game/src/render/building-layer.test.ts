import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { expect, it } from "vitest";
import { LotPropTemplates, placeLotProps } from "./building-assets";
import { buildingLod } from "./building-layer";

it("keeps the current building LOD near each threshold and handles zoom jumps", () => {
  const { simplifiedViewHeightMeters: mid, boxViewHeightMeters: far } =
    GAME_CONSTANTS.building;
  expect(buildingLod(mid, 0)).toBe(1);
  expect(buildingLod(mid - 1, 1)).toBe(1);
  expect(buildingLod(far, 0)).toBe(2);
  expect(buildingLod(far - 1, 2)).toBe(2);
  expect(buildingLod(mid, 2)).toBe(1);
  expect(buildingLod(mid / 2, 2)).toBe(0);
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
