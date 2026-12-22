import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { allowedStudioWrite, atomicWriteJson, assertStudioSha, readBlenderPrompt, sha256 } from "./server-lib.mjs";

test("studio allowlist rejects paths outside gameplay and registries", () => {
  const root = "C:/repo";
  assert.equal(allowedStudioWrite(root, "C:/repo/assets/buildings/a/gameplay.json"), true);
  assert.equal(allowedStudioWrite(root, "C:/repo/assets/registry/categories.json"), true);
  assert.equal(allowedStudioWrite(root, "C:/repo/assets/buildings/a/description.json"), false);
  assert.equal(allowedStudioWrite(root, "C:/repo/package.json"), false);
});

test("atomic JSON write is formatted and rewritable", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vgdev-studio-"));
  t.after(() => rm(root, { recursive: true }));
  const target = join(root, "assets", "buildings", "school", "gameplay.json");
  await mkdir(join(root, "assets", "buildings", "school"), { recursive: true });
  const result = await atomicWriteJson(target, { status: "approved" }, { root });
  assert.equal(await readFile(target, "utf8"), '{\n  "status": "approved"\n}\n');
  assert.equal(result.sha256, sha256(await readFile(target, "utf8")));
});

test("SHA conflict rejects stale writes", async () => {
  assert.throws(
    () => assertStudioSha("old", "disk changed"),
    (error) => error.code === "STUDIO_CONFLICT",
  );
  assert.doesNotThrow(() => assertStudioSha(sha256("disk"), "disk"));
});

test("prompt is read from the selected root each time and missing files fail", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vgdev-studio-prompt-"));
  t.after(() => rm(root, { recursive: true }));
  const directory = join(root, "docs", "agents");
  await mkdir(directory, { recursive: true });
  const file = join(directory, "blender-building-and-lot-prompt.md");
  await writeFile(file, "first");
  assert.equal(await readBlenderPrompt(root), "first");
  await writeFile(file, "updated");
  assert.equal(await readBlenderPrompt(root), "updated");
  await rm(file);
  await assert.rejects(readBlenderPrompt(root), { code: "ENOENT" });
});
