import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { changedFiles } from "./affected.mjs";
import {
  checkCacheMatches,
  checkCachePath,
  diffFingerprint,
  saveCheckCache,
} from "./check-fast-cache.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const quiet = process.argv.includes("--quiet");
const skipIfCurrent = process.argv.includes("--skip-if-current");

function run(label, command, args) {
  if (!quiet) console.log(`\n> ${label}`);
  try {
    execFileSync(command, args, {
      cwd: root,
      stdio: quiet ? ["ignore", "ignore", "inherit"] : "inherit",
      shell: process.platform === "win32",
    });
  } catch (error) {
    throw new Error(
      `${label} failed with exit code ${error.status ?? "unknown"}.`,
      {
        cause: error,
      },
    );
  }
}

const explicitFiles = [];
for (let index = 2; index < process.argv.length; index++) {
  if (process.argv[index] !== "--file") continue;
  const file = process.argv[index + 1];
  if (!file || file.startsWith("--"))
    throw new Error("--file requires a path.");
  const absolute = path.resolve(root, file);
  const relative = path.relative(root, absolute);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Changed file is outside the repository: ${file}`);
  }
  explicitFiles.push(relative);
  index++;
}

const baseIndex = process.argv.indexOf("--base");
const base = baseIndex >= 0 ? process.argv[baseIndex + 1] : undefined;
if (baseIndex >= 0 && (!base || base.startsWith("--"))) {
  throw new Error("--base requires a git ref.");
}
const changed = explicitFiles.length ? explicitFiles : changedFiles(base);
const normalized = changed.map((file) => file.replaceAll("\\", "/"));
const existing = normalized.filter((file) =>
  fs.existsSync(path.join(root, file)),
);
const tsFiles = existing.filter((file) => /\.(?:ts|tsx)$/.test(file));
const toolingFiles = existing.filter((file) =>
  /^tools\/(?:docs|tasks|testing)\/.*\.(?:mjs|js)$/.test(file),
);

function resolveBaseCommit() {
  if (!base) return "";
  const resolveCommit = (ref) =>
    execFileSync(
      "git",
      ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  try {
    return resolveCommit(base);
  } catch (error) {
    if (base !== "origin/main") throw error;
    const upstream = execFileSync(
      "git",
      ["rev-parse", "--abbrev-ref", "@{upstream}"],
      { cwd: root, encoding: "utf8" },
    ).trim();
    return resolveCommit(upstream);
  }
}

const checkFingerprint =
  base && explicitFiles.length === 0
    ? diffFingerprint(root, normalized, resolveBaseCommit())
    : undefined;
if (skipIfCurrent && checkFingerprint) {
  const cache = checkCachePath(root);
  if (checkCacheMatches(cache, checkFingerprint)) {
    console.log(
      "check:fast passed for the current diff; skipping duplicate checks.",
    );
    process.exit(0);
  }
}

if (!quiet) {
  console.log(
    changed.length
      ? `Changed files (${changed.length}): ${changed.join(", ")}`
      : "No local diff; running repository-wide core checks.",
  );
}

if (
  changed.length === 0 ||
  normalized.some((file) =>
    [
      "packages/shared/constants.ts",
      "packages/shared/scripts/generate-rust-constants.mjs",
      "packages/sim-core/src/constants.rs",
      "packages/map-core/src/constants.rs",
      "packages/world-format/src/constants.rs",
      "packages/shared/generated/building-validation-constants.json",
      "assets/roads/profiles.json",
    ].includes(file),
  )
) {
  run("generated constants", "pnpm", ["codegen:check"]);
}
if (
  changed.length === 0 ||
  normalized.some(
    (file) => file.startsWith("docs/tasks/") || file.startsWith("tools/tasks/"),
  )
) {
  run("task metadata", "pnpm", ["task", "check"]);
}

if (tsFiles.length || toolingFiles.length) {
  run("ESLint on changed files", "pnpm", [
    "exec",
    "eslint",
    ...tsFiles,
    ...toolingFiles,
    "--max-warnings=0",
  ]);
}
if (
  normalized.some(
    (file) =>
      /^apps\/game\/(?:src\/.*\.(?:ts|tsx)$|(?:package|tsconfig)\.json)$/.test(
        file,
      ) ||
      /^packages\/shared\/.*\.ts$/.test(file) ||
      [
        "package.json",
        "pnpm-lock.yaml",
        "packages/shared/package.json",
      ].includes(file),
  )
) {
  run("game TypeScript", "pnpm", [
    "--filter",
    "@vgdev/game",
    "exec",
    "tsc",
    "--noEmit",
  ]);
}
const gameSourceFiles = tsFiles.filter((file) =>
  file.startsWith("apps/game/src/"),
);
if (normalized.some((file) => /^apps\/game\/src\/.*\.(?:ts|tsx)$/.test(file))) {
  run("related game unit tests", "pnpm", [
    "--filter",
    "@vgdev/game",
    "exec",
    "vitest",
    ...(gameSourceFiles.length ? ["related"] : []),
    "--run",
    ...gameSourceFiles.map((file) => file.slice("apps/game/".length)),
  ]);
}
for (const [directory, crate] of [
  ["packages/sim-core/", "sim-core"],
  ["packages/map-core/", "map-core"],
]) {
  if (normalized.some((file) => file.startsWith(directory))) {
    run(`${crate} tests`, "cargo", ["test", "-p", crate]);
  }
}
if (
  normalized.some(
    (file) => file.startsWith("tools/tasks/") || file.startsWith("docs/tasks/"),
  )
) {
  run("task tooling tests", "pnpm", ["test:tasks"]);
}
if (normalized.some((file) => file.startsWith("tools/testing/"))) {
  run("testing tooling tests", "node", ["--test", "tools/testing/*.test.mjs"]);
}
if (normalized.some((file) => file.startsWith("tools/road-catalog/"))) {
  run("road catalog tests", "pnpm", ["test:road-catalog"]);
}
if (normalized.some((file) => file.startsWith("apps/studio/"))) {
  run("studio tests", "pnpm", ["test:studio"]);
}
if (normalized.some((file) => file.startsWith("tools/building-description/"))) {
  run("building description tests", "pnpm", ["test:building-description"]);
}
if (normalized.some((file) => file.startsWith("packages/building-gen/"))) {
  run("building geometry TypeScript", "pnpm", [
    "--filter",
    "@vgdev/building-gen",
    "exec",
    "tsc",
  ]);
}
if (
  normalized.some(
    (file) =>
      file.startsWith("packages/building-gen/") ||
      file.startsWith("assets/props/") ||
      file === "docs/agents/blender-building-and-lot-prompt.md",
  )
) {
  run("building geometry tests", "pnpm", ["test:building-gen"]);
}
if (
  changed.length === 0 ||
  normalized.some(
    (file) =>
      file.startsWith("assets/props/") ||
      file === "tools/catalog/prompt-props.mjs" ||
      file === "docs/agents/blender-building-and-lot-prompt.md",
  )
) {
  run("prompt prop table", "pnpm", ["prompt-props:check"]);
}
if (!quiet) console.log("\ncheck:fast passed.");
if (checkFingerprint) {
  saveCheckCache(checkCachePath(root), checkFingerprint);
}
