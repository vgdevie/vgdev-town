import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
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
  const scripts = join(root, "tools", "blender", "scripts");
  const schemas = join(root, "packages", "shared", "schemas");
  await mkdir(scripts, { recursive: true });
  await mkdir(schemas, { recursive: true });
  const project = join(import.meta.dirname, "..", "..");
  for (const name of ["external_check.py", "main.py", "check.py", "material_roles.py"]) {
    await copyFile(join(project, "tools", "blender", "scripts", name), join(scripts, name));
  }
  await copyFile(
    join(project, "packages", "shared", "schemas", "building-ref-notes.schema.json"),
    join(schemas, "building-ref-notes.schema.json"),
  );
  const registry = join(root, "assets", "registry");
  await mkdir(registry, { recursive: true });
  for (const name of ["categories.json", "tags.json"]) {
    await copyFile(join(project, "assets", "registry", name), join(registry, name));
  }
  const file = join(directory, "blender-building-and-lot-prompt.md");
  await writeFile(file, "first");
  const first = await readBlenderPrompt(root);
  assert.ok(first.startsWith("first\n"));
  assert.match(first, /## Категории и теги[\s\S]*`residential\/medium`/);
  assert.match(first, /### external_check\.py/);
  assert.doesNotMatch(first, /__VGDEV_RULES__|__VGDEV_NOTES_SCHEMA__/);
  await writeFile(file, "updated");
  assert.ok((await readBlenderPrompt(root)).startsWith("updated\n"));
  await rm(join(scripts, "check.py"));
  await assert.rejects(readBlenderPrompt(root), { code: "ENOENT" });
  await rm(file);
  await assert.rejects(readBlenderPrompt(root), { code: "ENOENT" });
});

test("downloaded scripts validate actual Blender exports and report mass mismatches", {
  skip: process.env.BLENDER_PATH ? false : "BLENDER_PATH is not set",
  timeout: 180_000,
}, async (t) => {
  const project = join(import.meta.dirname, "..", "..");
  const root = await mkdtemp(join(tmpdir(), "vgdev external check "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const exec = promisify(execFile);
  const prompt = await readBlenderPrompt(project);
  const validator = join(root, "validator");
  await mkdir(validator);
  for (const name of ["external_check.py", "main.py", "check.py", "material_roles.py"]) {
    const section = prompt.split(`### ${name}\n\n\`\`\`python\n`)[1];
    assert.ok(section, `missing ${name}`);
    await writeFile(join(validator, name), section.split("\n```")[0]);
  }
  await exec(process.env.BLENDER_PATH, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python", join(project, "tools", "blender", "fixtures", "bundle.py"), "--", root,
  ], { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
  const bundle = join(root, "valid");
  await writeFile(join(bundle, "iso.png"), "fixture");
  const notes = {
    schema: "building-ref-notes/1",
    footprint_tiles: [1, 1],
    masses: [{ name: "main", bbox_m: [0, 0, 5, 7.5], floors: 1, roof: { type: "flat" } }],
    materials: [{ role: "wall_main", hex: "#ff0000" }],
  };
  const run = async () => {
    try {
      return await exec(process.env.BLENDER_PATH, [
        "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
        "--python", join(validator, "external_check.py"), "--", bundle,
      ], { timeout: 120_000 });
    } catch (error) {
      if (!error.stdout) throw error;
      return error;
    }
  };
  const report = (output) => JSON.parse(output.stdout.split("\n")
    .find((line) => line.startsWith("VGDEV_EXTERNAL_CHECK ")).slice("VGDEV_EXTERNAL_CHECK ".length));
  await writeFile(join(bundle, "notes.json"), JSON.stringify(notes));
  const valid = await run();
  assert.equal(report(valid).ok, true, valid.stdout + valid.stderr);
  notes.masses[0].bbox_m[0] = 0.3125;
  await writeFile(join(bundle, "notes.json"), JSON.stringify(notes));
  const invalid = await run();
  assert.notEqual(invalid.code, 0);
  assert.ok(report(invalid).issues.some(({ code }) => code === "MODEL_MASS_BOUNDS"));
  notes.masses[0].floors = "one";
  await writeFile(join(bundle, "notes.json"), JSON.stringify(notes));
  assert.ok(report(await run()).issues.some(({ code }) => code === "MODEL_NOTES"));
});
