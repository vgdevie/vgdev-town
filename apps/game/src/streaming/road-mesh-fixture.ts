/** roadMeshFixture: builds named road and bridge test scenes with the WASM FlatWorld. */
import init, { FlatWorld } from "../../../../packages/sim-core/pkg/sim_core.js";
import { GAME_CONSTANTS, ROAD_PROFILES } from "@vgdev/shared";

export type RoadMeshScene =
  | "road_surfaces"
  | "road_bridges"
  | "road_connections"
  | "road_median_diagonal"
  | "road_levels"
  | "road_ramp_river"
  | "road_ramp_diagonal_bridge"
  | "road_bridge_crossing"
  | "road_bridge_junctions"
  | "road_highway_mountains"
  | "road_highway_median_ramp"
  | "road_highway_ramp_fork"
  | "road_auxiliary_lanes"
  | "road_highway_ramp_split"
  | "road_junction_corners"
  | "traffic_intersection"
  | "traffic_congestion";

export async function roadMeshFixture(
  scene: RoadMeshScene,
  onLanes?: (
    serialized: string,
    congestion?: readonly { id: string; speedRatio: number }[],
  ) => void,
): Promise<{ cx: number; cz: number; buffer: ArrayBuffer }[]> {
  await init();
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const padding = GAME_CONSTANTS.debug.roadCatalogPaddingTiles;
  const world = new FlatWorld(-side, -side, side - 1, side - 1);
  try {
    if (scene === "traffic_intersection" || scene === "traffic_congestion") {
      const arm = side / 2 - padding;
      world.buildRoadPath(
        Int32Array.from([-arm, 0, arm, 0]),
        "street",
        "follow",
        0,
      );
      world.buildRoadPath(
        Int32Array.from([0, -arm, 0, arm]),
        "street",
        "follow",
        0,
      );
    } else if (scene === "road_junction_corners") {
      for (const [profile, path] of [
        ["highway", [-13, -3, -13, 8]],
        ["ramp", [-12, 0, -12, 3, -10, 3]],
        ["highway", [-6, -3, -6, 8]],
        ["ramp", [-5, 0, -5, 3, -3, 5]],
        ["regional", [8, -3, 8, 8]],
        ["street", [8, 2, 13, 2]],
        ["street", [-12, -12, -6, -12, -6, -6]],
        ["street", [-1, -12, 6, -12]],
        ["street", [2, -12, 2, -6]],
        ["street", [-4, 11, 0, 11, 0, 14]],
      ] as const) {
        world.buildRoadPath(Int32Array.from(path), profile, "follow", 0);
      }
    } else if (scene === "road_highway_median_ramp") {
      world.paintWater(
        Int32Array.from(
          Array.from({ length: side * 2 }, (_, index) =>
            [-1, 0].flatMap((x) => [x, index - side]),
          ).flat(),
        ),
        true,
      );
      world.buildRoadPath(
        Int32Array.from([-8, -3, 8, -3]),
        "highway",
        "follow",
        0,
      );
      world.buildRoadPath(
        Int32Array.from([8, -2, -8, -2]),
        "highway",
        "follow",
        0,
      );
    } else if (scene === "road_highway_ramp_split") {
      // Right-hand split, merge into the highway, and a left-hand split.
      for (const [profile, path] of [
        ["highway", [0, -5, 0, -1]],
        ["ramp", [0, 0, 0, 5]],
        ["ramp", [1, 0, 1, 5]],
        ["highway", [6, -1, 6, -5]],
        ["ramp", [6, 5, 6, 0]],
        ["ramp", [7, 5, 7, 0]],
        ["highway", [-6, -5, -6, -1]],
        ["ramp", [-6, 0, -6, 5]],
        ["ramp", [-7, 0, -7, 5]],
      ] as const) {
        world.buildRoadPath(Int32Array.from(path), profile, "follow", 0);
      }
    } else if (scene === "road_highway_ramp_fork") {
      world.buildRoadPath(
        Int32Array.from([-8, 0, 8, 0]),
        "highway",
        "follow",
        0,
      );
      world.buildRoadPath(
        Int32Array.from([-4, 1, -4, 4, -6, 4]),
        "ramp",
        "follow",
        0,
      );
      world.buildRoadPath(
        Int32Array.from([6, 4, 4, 4, 4, 1]),
        "ramp",
        "follow",
        0,
      );
    } else if (scene === "road_auxiliary_lanes") {
      for (const [x, length, entry, diagonal] of [
        [-13, 2, false, false],
        [-8, 2, true, false],
        [-3, 5, false, true],
        [2, 5, true, true],
        [7, 10, false, false],
        [12, 10, true, true],
      ] as const) {
        world.buildRoadPath(
          Int32Array.from([x, -3, x, length + 5]),
          "highway",
          "follow",
          0,
        );
        const path = entry
          ? diagonal
            ? [x + 3, -3, x + 1, -1, x + 1, length]
            : [x + 3, -1, x + 1, -1, x + 1, length]
          : diagonal
            ? [x + 1, 0, x + 1, length, x + 3, length + 2]
            : [x + 1, 0, x + 1, length + 1, x + 3, length + 1];
        world.buildRoadPath(Int32Array.from(path), "ramp", "follow", 0);
      }
      world.buildRoadPath(
        Int32Array.from([0, -15, 5, -10]),
        "highway",
        "follow",
        0,
      );
      world.buildRoadPath(
        Int32Array.from([1, -16, 6, -11, 9, -11]),
        "ramp",
        "follow",
        0,
      );
    } else if (scene === "road_highway_mountains") {
      for (const halfWidth of [8, 5, 2]) {
        world.editTerrain(0, -halfWidth, -side, halfWidth, side - 1, 1, false);
      }
      world.buildRoadPath(
        Int32Array.from([-12, -1, 12, -1]),
        "highway",
        "follow",
        0,
      );
      world.buildRoadPath(
        Int32Array.from([13, 0, -13, 0]),
        "highway",
        "follow",
        0,
      );
    } else if (scene === "road_ramp_river") {
      world.editTerrain(0, -side, -side, side - 1, side - 1, 1, false);
      world.editTerrain(1, -1, -side, 0, side - 1, 1, true);
      world.paintWater(
        Int32Array.from(
          Array.from({ length: side * 2 }, (_, index) =>
            [-1, 0].flatMap((x) => [x, index - side]),
          ).flat(),
        ),
        true,
      );
      world.buildRoadPathLevels(
        Int32Array.from([-8, 0, 8, 0]),
        "street",
        0,
        0,
        false,
        true,
      );
    } else if (scene === "road_levels") {
      for (const [z, level] of [
        [-8, 0],
        [-2, 1],
        [4, 2],
      ]) {
        for (const path of [
          [-11, z, 11, z],
          [11, z + 1, -11, z + 1],
        ]) {
          world.buildRoadPathLevels(
            Int32Array.from(path),
            "highway",
            level,
            level,
            true,
            true,
          );
        }
      }
      world.buildRoadPathLevels(
        Int32Array.from([-10, -13, 10, -13]),
        "street",
        0,
        1,
        false,
        true,
      );
      world.buildRoadPathLevels(
        Int32Array.from([-10, 10, 10, 10]),
        "street",
        1,
        2,
        false,
        true,
      );
      // Level 1 ramp bridges whose segments meet in 90 degree left and right
      // turns in all four rotations (M5-11).
      for (const path of [
        [-13, 12, -9, 12],
        [-9, 12, -9, 15],
        [-9, 15, -5, 15],
        [5, 15, 9, 15],
        [9, 15, 9, 12],
        [9, 12, 13, 12],
      ]) {
        world.buildRoadPathLevels(
          Int32Array.from(path),
          "ramp",
          1,
          1,
          true,
          true,
        );
      }
    } else if (scene === "road_bridge_junctions") {
      world.buildRoadPath(
        Int32Array.from([-7, 6, 3, 6]),
        "street",
        "follow",
        0,
      );
      for (const [profile, path] of [
        ["transit", [-13, -7, -5, -7]],
        ["ramp", [-9, -7, -9, -2]],
        ["regional", [3, -7, 11, -7]],
        ["street", [7, -11, 7, -3]],
        ["transit", [-7, 6, -2, 6, -2, 11]],
        ["ramp", [-2, 6, 3, 6]],
      ] as const) {
        world.buildRoadPathLevels(
          Int32Array.from(path),
          profile,
          1,
          1,
          true,
          true,
        );
      }
    } else if (scene === "road_bridge_crossing") {
      // Level 2 bridges cross level 1 bridges on a shared tile: west — the
      // upper deck along X is built first; east — the lower deck along X is
      // built first and the upper one along Z (M5-14).
      for (const [path, level] of [
        [[-9, -3, -1, -3], 2],
        [[-5, -7, -5, 1], 1],
        [[1, 4, 9, 4], 1],
        [[5, 0, 5, 8], 2],
      ] as const) {
        world.buildRoadPathLevels(
          Int32Array.from(path),
          "street",
          level,
          level,
          true,
          true,
        );
      }
    } else if (scene === "road_ramp_diagonal_bridge") {
      // Level 1 ramp bridges with 45° stretches in both orientations; the
      // first one crosses a ground street that must stay free of columns.
      world.buildRoadPath(
        Int32Array.from([-6, -15, -6, -1]),
        "street",
        "follow",
        0,
      );
      for (const path of [
        [-14, -10, -10, -10, -2, -2, 2, -2],
        [12, 1, 8, 1, 0, 9, -4, 9],
      ]) {
        world.buildRoadPathLevels(
          Int32Array.from(path),
          "ramp",
          1,
          1,
          true,
          true,
        );
      }
    } else if (scene === "road_median_diagonal") {
      for (const path of [
        [-8, 4, -3, 4, 1, 0, 1, -5],
        [2, -5, 2, 0, -3, 5, -8, 5],
      ]) {
        world.buildRoadPath(Int32Array.from(path), "highway", "follow", 0);
      }
    } else if (scene === "road_connections") {
      const arm = side / 4;
      const inset = side - arm;
      const highwayX = side / 2 + padding * 2;
      const halfLength = arm + padding * 2;
      for (const [profile, path] of [
        ["street", [-inset, -inset, -inset, -side / 2]],
        ["street", [-inset, -side / 2, -side / 2, -arm]],
        ["street", [-arm - padding, halfLength, arm - padding, halfLength]],
        ["street", [-arm - padding, arm / 2, arm - padding, highwayX]],
        ["highway", [highwayX, -inset, highwayX, inset]],
        [
          "highway",
          [highwayX + padding, -halfLength, highwayX + padding, halfLength],
        ],
      ] as const) {
        world.buildRoadPath(Int32Array.from(path), profile, "follow", 0);
      }
      world.setRoadOnewayAtTiles(
        Int32Array.from(
          Array.from({ length: halfLength * 2 + 1 }, (_, index) => [
            highwayX + padding,
            index - halfLength,
          ]).flat(),
        ),
        true,
        false,
        "",
      );
    } else {
      const bridges = scene === "road_bridges";
      if (bridges) {
        world.paintWater(
          Int32Array.from(
            Array.from({ length: side * 2 }, (_, index) =>
              [-padding * 2, -padding, 0].flatMap((x) => [x, index - side]),
            ).flat(),
          ),
          true,
        );
      }
      Object.keys(ROAD_PROFILES).forEach((profile, index) => {
        const z = -side + padding * 2 + index * padding * 2;
        world.buildRoadPath(
          Int32Array.from([-side + padding, z, side - padding - 1, z]),
          profile,
          bridges ? "fixed" : "follow",
          bridges ? GAME_CONSTANTS.terrain.bridgeLevelSteps : 0,
        );
      });
      if (!bridges)
        world.buildRoadPath(
          Int32Array.from([
            -side + padding * 2,
            side - padding * 2,
            -side / 2,
            side / 2,
          ]),
          "street",
          "follow",
          0,
        );
      if (!bridges) {
        world.buildRoadPath(
          Int32Array.from([
            -side / 2 + padding * 2,
            side / 2,
            side / 2,
            side / 2,
          ]),
          "street",
          "follow",
          0,
        );
        world.buildRoadPath(
          Int32Array.from([0, side / 4, 0, side - padding]),
          "dirt",
          "follow",
          0,
        );
      }
    }
    const serialized = world.laneGraph(-side, -side, side - 1, side - 1);
    if (scene === "traffic_congestion") {
      const graph: { segments?: { id: string }[] } = JSON.parse(serialized);
      const speedRatios = [0.95, 0.65, 0.25] as const;
      onLanes?.(
        serialized,
        graph.segments?.map((segment, index) => ({
          id: segment.id,
          speedRatio: speedRatios[index % speedRatios.length],
        })),
      );
    } else {
      onLanes?.(serialized);
    }
    const result = [];
    for (const cz of [-1, 0]) {
      for (const cx of [-1, 0]) {
        result.push({
          cx,
          cz,
          buffer: new Uint8Array(world.getChunk(cx, cz)).buffer,
        });
      }
    }
    return result;
  } finally {
    world.free();
  }
}
