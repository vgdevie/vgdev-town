import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

if (!existsSync(new URL("../dist/sw.js", import.meta.url))) {
  throw new Error(
    "Build the production PWA into dist before running PWA tests.",
  );
}
const vite = fileURLToPath(
  new URL("../node_modules/vite/bin/vite.js", import.meta.url),
);
for (const args of [
  ["build", "--outDir", ".pwa-test-a", "--logLevel", "warn"],
  ["build", "--outDir", ".pwa-test-c", "--logLevel", "warn"],
  [
    "build",
    "--mode",
    "capacitor",
    "--outDir",
    ".pwa-test-native",
    "--logLevel",
    "warn",
  ],
]) {
  const result = spawnSync(process.execPath, [vite, ...args], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    stdio: "inherit",
  });
  if (result.status !== 0)
    throw new Error(
      `Preparing test build failed: ${result.error ?? result.status}`,
    );
}
