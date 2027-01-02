/** surfaceFixture: test terrain with all surface types and a snow-line mountain. */
import { GAME_CONSTANTS } from "@vgdev/shared";
import { fixtureChunks } from "./chunk-fixture";

export function surfaceFixture(
  painted = false,
): ReturnType<typeof fixtureChunks> {
  const { terrain } = GAME_CONSTANTS;
  if (painted) {
    const codes = [
      terrain.surfaceDirt,
      terrain.surfaceSand,
      terrain.surfaceRock,
      terrain.surfaceGrass,
      terrain.surfacePavement,
      terrain.surfaceTile,
    ];
    const height = (z: number) => Math.max(0, Math.min(4, z + 1));
    return fixtureChunks((x, z) => ({
      corners: [height(z + 1), height(z + 1), height(z), height(z)],
      surface: codes[Math.floor((x + 6) / 2)] ?? terrain.surfaceGrass,
      water: false,
    }));
  }
  const baseHeight = terrain.alpineRockSteps - 1;
  const height = (x: number, z: number) =>
    baseHeight +
    Math.max(
      0,
      terrain.snowLineSteps -
        baseHeight -
        Math.max(0, Math.max(Math.abs(x + 7), Math.abs(z + 7)) - 3),
    );
  return fixtureChunks((x, z) => {
    let surface: number = terrain.surfaceGrass;
    if (x >= -10 && x <= -5 && z >= 1 && z <= 6) {
      surface = terrain.surfaceSand;
    } else if (x >= -4 && x <= 1 && z >= 7 && z <= 12) {
      surface = terrain.surfaceDirt;
    } else if (x >= 4 && x <= 9 && z >= 3 && z <= 8) {
      surface = terrain.surfaceRock;
    } else if (x >= 5 && x <= 10 && z >= 9 && z <= 14) {
      surface = terrain.surfacePavement;
    }
    return {
      corners: [
        height(x, z + 1),
        height(x + 1, z + 1),
        height(x + 1, z),
        height(x, z),
      ],
      surface,
      water: false,
    };
  });
}
