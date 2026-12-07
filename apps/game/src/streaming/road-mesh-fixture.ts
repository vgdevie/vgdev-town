import init, { FlatWorld } from "../../../../packages/sim-core/pkg/sim_core.js";
import { GAME_CONSTANTS, ROAD_PROFILES } from "@vgdev/shared";

export async function roadMeshFixture(
  bridges = false,
  onLanes?: (serialized: string) => void,
  connections = false,
  diagonalMedians = false,
): Promise<{ cx: number; cz: number; buffer: ArrayBuffer }[]> {
  await init();
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const padding = GAME_CONSTANTS.debug.roadCatalogPaddingTiles;
  const world = new FlatWorld(-side, -side, side - 1, side - 1);
  try {
    if (diagonalMedians) {
      for (const path of [
        [-8, 4, -3, 4, 1, 0, 1, -5],
        [2, -5, 2, 0, -3, 5, -8, 5],
      ]) {
        world.buildRoadPath(Int32Array.from(path), "highway", "follow", 0);
      }
    } else if (connections) {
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
    onLanes?.(world.laneGraph(-side, -side, side - 1, side - 1));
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
