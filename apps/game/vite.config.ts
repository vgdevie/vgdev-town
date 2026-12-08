import { configDefaults, defineConfig } from "vitest/config";
import { GAME_CONSTANTS } from "../../packages/shared/constants";
import { configurePwa } from "./pwa/build.mjs";

export default defineConfig(({ command, mode }) => ({
  ...configurePwa(
    command === "build" && mode !== "capacitor",
    GAME_CONSTANTS.pwa.immutableMaxAgeSeconds,
  ),
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    exclude:
      process.env.ROAD_SCENE_GOLDENS === "1"
        ? configDefaults.exclude
        : [
            ...configDefaults.exclude,
            "src/streaming/road-scene-golden.test.ts",
          ],
  },
}));
