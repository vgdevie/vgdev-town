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

it("colors lane segments by their measured speed ratio", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const overlay = new LaneOverlay(scene);
    const graph = {
      lanes: ["fast", "moderate", "slow"].map((id) => ({
        id,
        laneType: "drive",
        points: [
          { x: 0, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
        ],
      })),
      connections: [],
      conflicts: [],
      segments: ["fast", "moderate", "slow"].map((id) => ({
        id: `segment-${id}`,
        laneIds: [id],
      })),
    };
    const buffer = new TextEncoder().encode(JSON.stringify(graph)).buffer;
    overlay.update(
      [buffer],
      [
        { id: "segment-fast", speedRatio: 0.9 },
        { id: "segment-moderate", speedRatio: 0.6 },
        { id: "segment-slow", speedRatio: 0.2 },
      ],
    );

    expect(scene.meshes.map((mesh) => mesh.name)).toEqual([
      "lane-overlay-#4daf4a",
      "lane-overlay-#fee08b",
      "lane-overlay-#d73027",
    ]);
    expect(() =>
      overlay.update([buffer], [{ id: "segment-fast", speedRatio: 1.1 }]),
    ).toThrow("Congestion data contains an invalid segment.");
    overlay.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

it("keeps the selected vehicle route visible over the lane layer", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const overlay = new LaneOverlay(scene);
    const buffer = new TextEncoder().encode(
      JSON.stringify({
        lanes: [
          {
            id: "route-lane",
            laneType: "drive",
            points: [
              { x: 0, y: 0, z: 0 },
              { x: 10, y: 0, z: 0 },
            ],
          },
          {
            id: "other-lane",
            laneType: "drive",
            points: [
              { x: 0, y: 0, z: 5 },
              { x: 10, y: 0, z: 5 },
            ],
          },
        ],
        connections: [],
        conflicts: [],
      }),
    ).buffer;

    overlay.update([buffer], undefined, ["route-lane"], false);

    expect(scene.meshes.map((mesh) => mesh.name)).toEqual([
      "lane-overlay-#00d5ff",
    ]);
    overlay.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});
