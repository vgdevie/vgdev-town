/** chunkSeamsFixture: hill with surface patches for checking terrain seams between chunks. */
import { GAME_CONSTANTS } from "@vgdev/shared";
import { fixtureChunks } from "./chunk-fixture";

export function chunkSeamsFixture(): Promise<
  { cx: number; cz: number; buffer: ArrayBuffer }[]
> {
  const heightAt = (x: number, z: number) =>
    Math.max(0, 4 - Math.max(Math.abs(x), Math.abs(z)));
  return fixtureChunks((x, z) => {
    let surface: number = GAME_CONSTANTS.terrain.surfaceGrass;
    if (x >= -7 && x <= -4 && z >= -2 && z <= 2) {
      surface = GAME_CONSTANTS.terrain.surfaceDirt;
    } else if (x >= 4 && x <= 7 && z >= -2 && z <= 2) {
      surface = GAME_CONSTANTS.terrain.surfaceRock;
    } else if (z >= 4 && z <= 7 && x >= -2 && x <= 2) {
      surface = GAME_CONSTANTS.terrain.surfaceSand;
    } else if (z >= -7 && z <= -4 && x >= -2 && x <= 2) {
      surface = GAME_CONSTANTS.terrain.surfacePavement;
    }
    return {
      corners: [
        heightAt(x, z + 1),
        heightAt(x + 1, z + 1),
        heightAt(x + 1, z),
        heightAt(x, z),
      ],
      surface,
      water: false,
    };
  });
}
