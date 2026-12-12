#!/usr/bin/env node
// Builds the game copies of building assets into apps/game/public/buildings.
// `--check` rebuilds into a temporary directory and fails on any difference.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPreviewMetadata } from "./cli.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const outputRoot = path.join(root, "apps", "game", "public", "buildings");
const GAME_BUILDINGS = ["school_4x4"];
const GAME_FILES = ["model.glb", "albedo.png", "emissive.png", "preview.json"];

async function buildInto(name, directory) {
  const descriptionFile = path.join(
    root,
    "assets",
    "buildings",
    name,
    "description.json",
  );
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "tools/building-description/cli.mjs",
      "build",
      descriptionFile,
      directory,
    ],
    { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
  );
  const value = JSON.parse(await readFile(descriptionFile, "utf8"));
  await createPreviewMetadata({ path: descriptionFile, value }, directory, 0, {
    game: true,
  });
}

async function main(args) {
  const check = args.includes("--check");
  const scratch = await mkdtemp(path.join(tmpdir(), "vgdev-game-buildings-"));
  const stale = [];
  try {
    for (const name of GAME_BUILDINGS) {
      const built = path.join(scratch, name);
      await mkdir(built, { recursive: true });
      await buildInto(name, built);
      const target = path.join(outputRoot, name);
      if (!check) await mkdir(target, { recursive: true });
      for (const file of GAME_FILES) {
        const next = await readFile(path.join(built, file));
        if (check) {
          const current = await readFile(path.join(target, file)).catch(
            () => undefined,
          );
          if (!current || !current.equals(next)) stale.push(`${name}/${file}`);
        } else {
          await writeFile(path.join(target, file), next);
        }
      }
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  if (stale.length) {
    throw new Error(
      `Game building assets are stale (run pnpm building:game-assets): ${stale.join(", ")}`,
    );
  }
  console.log(
    check
      ? "Game building assets are up to date."
      : `Wrote ${GAME_BUILDINGS.length} game building asset(s) to ${path.relative(root, outputRoot)}.`,
  );
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
