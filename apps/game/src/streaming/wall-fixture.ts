/** wallFixture: raised square plateau test terrain for cliff walls. */
import { GAME_CONSTANTS } from "@vgdev/shared";
import { fixtureChunks } from "./chunk-fixture";

export function wallFixture(): ReturnType<typeof fixtureChunks> {
  const rise = GAME_CONSTANTS.terrain.naturalCliffMinSteps;
  const radius = GAME_CONSTANTS.debug.testCliffRadiusTiles;
  return fixtureChunks((x, z) => {
    const height =
      x >= -radius && x < radius && z >= -radius && z < radius ? rise : 0;
    return {
      corners: [height, height, height, height],
      surface: GAME_CONSTANTS.terrain.surfaceGrass,
      water: false,
    };
  });
}
