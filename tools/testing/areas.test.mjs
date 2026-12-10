import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  affectedAreas,
  areasForFiles,
  changedFiles,
  changedVisualSpecs,
} from "./affected.mjs";

test("road changes select roads but not water", () => {
  const areas = areasForFiles(["apps/game/src/streaming/road-geometry.ts"]);
  assert.ok(areas.includes("roads"));
  assert.ok(!areas.includes("water"));
});

test("shared contracts select every test area", () => {
  const areas = areasForFiles(["packages/shared/constants.ts"]);
  assert.deepEqual(areas, [
    "roads",
    "traffic",
    "terrain",
    "water",
    "walls",
    "chunks",
    "ui",
    "buildings",
    "worldgen",
    "pwa",
  ]);
});

test("no changed files do not schedule unrelated visual suites", () => {
  assert.deepEqual(areasForFiles([]), []);
});

test("changes to Playwright configuration select every area and explain why", () => {
  const file = "apps/game/playwright.config.ts";
  const result = affectedAreas([file]);
  assert.deepEqual(
    result.areas,
    areasForFiles(["packages/shared/constants.ts"]),
  );
  assert.deepEqual(result.reasons, [
    `shared code or test infrastructure: ${file}`,
  ]);
});

test("a changed visual spec runs by path instead of selecting every area", () => {
  const file = "apps/game/visual-tests/chunk-seams.spec.ts";
  assert.deepEqual(areasForFiles([file]), []);
  assert.deepEqual(changedVisualSpecs([file]), [file]);
});

test("a changed visual spec already covered by an affected tag is not repeated", () => {
  assert.deepEqual(
    changedVisualSpecs(["apps/game/visual-tests/traffic.spec.ts"], ["traffic"]),
    [],
  );
});

test("vehicle renderer changes select traffic visual tests", () => {
  assert.deepEqual(
    areasForFiles(["apps/game/src/render/vehicle-renderer.ts"]),
    ["traffic"],
  );
});

test("PWA test config changes select the PWA suite", () => {
  assert.deepEqual(areasForFiles(["apps/game/pwa-playwright.config.ts"]), [
    "pwa",
  ]);
});

test("affected files combine a commit range with staged, unstaged and untracked paths", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vgdev-affected-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" });
  const write = (file, content) =>
    fs.writeFileSync(path.join(root, file), content);
  const commit = (message) =>
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      message,
    );
  git("init", "-q");
  write("edited.ts", "before");
  git("add", "edited.ts");
  commit("base");
  git("tag", "base");
  write("committed.ts", "feature");
  git("add", "committed.ts");
  commit("feature");
  write("edited.ts", "after");
  write("staged.ts", "staged");
  git("add", "staged.ts");
  write("local change.ts", "untracked");
  const local = ["edited.ts", "local change.ts", "staged.ts"];
  assert.deepEqual(changedFiles("HEAD", root), local);
  assert.deepEqual(changedFiles("base", root), ["committed.ts", ...local]);
  assert.throws(() => changedFiles("missing", root), /Cannot resolve base ref/);
});
