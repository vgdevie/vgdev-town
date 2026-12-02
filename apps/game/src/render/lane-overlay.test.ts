import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { expect, it } from "vitest";
import { LaneOverlay } from "./lane-overlay";

it("renders worker graph data in rebased coordinates and clears it", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const overlay = new LaneOverlay(scene);
    overlay.setOrigin(1000, -1000);
    const graph = {
      lanes: [
        {
          id: "lane",
          laneType: "drive",
          points: [
            { x: 1000, y: 0, z: -1000 },
            { x: 1010, y: 0, z: -1000 },
          ],
        },
      ],
      connections: [],
      conflicts: [{ point: { x: 1005, y: 0, z: -1000 } }],
    };
    overlay.update([new TextEncoder().encode(JSON.stringify(graph)).buffer]);
    expect(scene.meshes).toHaveLength(2);
    const positions = scene.meshes[0].getVerticesData("position");
    expect(positions?.[0]).toBe(0);
    expect(positions?.[2]).toBe(0);
    overlay.setOrigin(1160, -1000);
    expect(scene.meshes[0].position.x).toBe(-160);
    overlay.update([]);
    expect(scene.meshes).toHaveLength(0);
    expect(() =>
      overlay.update([new TextEncoder().encode("{}").buffer]),
    ).toThrow();
    overlay.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});
