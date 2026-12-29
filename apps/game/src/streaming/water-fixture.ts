/** waterFixture: river, lake, slope and quay test terrain scenes. */
import { GAME_CONSTANTS } from "@vgdev/shared";
import { fixtureChunks, type FixtureTile } from "./chunk-fixture";

export type WaterFixture =
  "water_river_3drops" | "water_depths" | "water_slope_seam" | "quay";

function river(x: number, z: number): FixtureTile {
  const [west, east] =
    x <= -4
      ? [7, 7]
      : x === -3
        ? [7, 6]
        : x <= -1
          ? [6, 6]
          : x === 0
            ? [4, 4]
            : x === 1
              ? [4, 3]
              : x === 2
                ? [3, 3]
                : x === 3
                  ? [2, 2]
                  : x === 4
                    ? [2, 1]
                    : x === 5
                      ? [1, 1]
                      : [-1, -1];
  const island = x >= -7 && x <= -6 && z >= 6 && z <= 7;
  const wet = x >= -9 && x <= 9 && !island;
  return {
    corners: [west, east, east, west],
    surface:
      island || Math.abs(z) <= 13
        ? GAME_CONSTANTS.terrain.surfaceSand
        : GAME_CONSTANTS.terrain.surfaceGrass,
    water: wet,
  };
}

function lake(x: number, z: number): FixtureTile {
  return {
    corners: [0, 0, 0, 0],
    surface:
      Math.max(Math.abs(x), Math.abs(z)) <= 7
        ? GAME_CONSTANTS.terrain.surfaceSand
        : GAME_CONSTANTS.terrain.surfaceGrass,
    water: Math.max(Math.abs(x), Math.abs(z)) <= 6,
  };
}

function slopes(x: number, z: number): FixtureTile {
  const height = (vx: number, vz: number) =>
    (vx === -1 && vz === 1) || (vx === 0 && vz === 0) ? 1 : 0;
  return {
    corners: [
      height(x, z + 1),
      height(x + 1, z + 1),
      height(x + 1, z),
      height(x, z),
    ],
    surface: GAME_CONSTANTS.terrain.surfaceGrass,
    water: Math.max(Math.abs(x), Math.abs(z)) <= 6 && !(x === 4 && z === 3),
  };
}

function quay(x: number, z: number): FixtureTile {
  const high = x <= 0;
  return {
    corners: high ? [2, 2, 2, 2] : [0, 0, 0, 0],
    surface: high
      ? GAME_CONSTANTS.terrain.surfaceGrass
      : GAME_CONSTANTS.terrain.surfaceSand,
    water: !high && Math.abs(z) <= 7,
  };
}

export function waterFixture(
  scene: WaterFixture,
): Promise<{ cx: number; cz: number; buffer: ArrayBuffer }[]> {
  const tileAt =
    scene === "water_river_3drops"
      ? river
      : scene === "water_depths"
        ? lake
        : scene === "water_slope_seam"
          ? slopes
          : quay;
  return fixtureChunks(tileAt);
}
