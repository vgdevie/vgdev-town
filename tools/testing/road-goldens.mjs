import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const update = process.argv.includes("--update");
const pnpm = process.env.npm_execpath;
if (!pnpm)
  throw new Error(
    "Run via pnpm test:road-goldens or pnpm road-goldens:update.",
  );
const commands = [
  {
    command: process.execPath,
    args: ["tools/testing/wasm-stamp.mjs"],
  },
  {
    command: process.execPath,
    args: [
      pnpm,
      "--filter",
      "@vgdev/game",
      "exec",
      "vitest",
      "run",
      "src/streaming/road-geometry-golden.test.ts",
      "src/streaming/road-scene-golden.test.ts",
    ],
  },
  {
    command: "cargo",
    args: [
      "test",
      "-p",
      "sim-core",
      "road_graph_goldens",
      ...(update ? ["--", "--nocapture"] : []),
    ],
  },
];

for (const { command, args } of commands) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: {
      ...process.env,
      ROAD_SCENE_GOLDENS: "1",
      UPDATE_ROAD_GOLDENS: update ? "1" : "0",
    },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
