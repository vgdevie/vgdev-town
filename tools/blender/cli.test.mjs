import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";
import { decodeImage } from "../building-description/validate.mjs";
import { checkBundle } from "./cli.mjs";

const exec = promisify(execFile);
const cli = join(import.meta.dirname, "cli.mjs");
const { blenderTimeoutMs: timeout, blenderViewPixels } =
  GAME_CONSTANTS.building;

async function run(args, env = process.env) {
  try {
    const { stdout } = await exec(
      process.execPath,
      ["--experimental-strip-types", cli, ...args],
      { env, timeout },
    );
    return { exit: 0, report: JSON.parse(stdout) };
  } catch (error) {
    if (!Number.isInteger(error.code) || !error.stdout) throw error;
    return { exit: error.code, report: JSON.parse(error.stdout) };
  }
}

test("doctor reports a missing configured Blender executable", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "vgdev missing blender "));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { exit, report } = await run(["doctor"], {
    ...process.env,
    BLENDER_PATH: join(directory, "not-installed.exe"),
  });
  assert.equal(exit, 1);
  assert.equal(report.ok, false);
  assert.equal(report.issues[0].code, "BLENDER_NOT_FOUND");
  assert.match(report.issues[0].message, /BLENDER_PATH/);
});

test(
  "headless Blender reference bundles",
  {
    skip: process.env.BLENDER_PATH ? false : "BLENDER_PATH is not set",
    timeout: 3 * timeout,
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "vgdev blender bundles "));
    t.after(() => rm(root, { recursive: true, force: true }));
    await exec(
      process.env.BLENDER_PATH,
      [
        "--background",
        "--factory-startup",
        "--disable-autoexec",
        "--python-exit-code",
        "1",
        "--python",
        join(import.meta.dirname, "fixtures", "bundle.py"),
        "--",
        root,
      ],
      { timeout, windowsHide: true },
    );
    const notes = {
      schema: "building-ref-notes/1",
      footprint_tiles: [1, 1],
      masses: [
        {
          name: "main",
          bbox_m: [0, 0, 5, 7.5],
          floors: 1,
          roof: { type: "flat" },
        },
      ],
      materials: [{ role: "wall_main", hex: "#ff0000" }],
    };
    for (const name of ["valid", "off grid", "missing role"]) {
      await writeFile(join(root, name, "notes.json"), JSON.stringify(notes));
    }
    const valid = join(root, "valid");

    await t.test("doctor renders and reports the executable", async () => {
      const { exit, report } = await run(["doctor"]);
      assert.equal(exit, 0, JSON.stringify(report));
      assert.match(report.version, /^[45]\./);
      assert.equal(report.render.format, "PNG");
      assert.match(report.path, /blender(?:\.exe)?$/i);
    });
    await t.test(
      "a valid bundle passes without running its registered text",
      async () => {
        const { exit, report } = await run(["check", valid]);
        assert.equal(exit, 0, JSON.stringify(report));
        assert.equal(report.sourceScene, "checked");
        assert.deepEqual(report.issues, []);
        assert.deepEqual(report.files["shape.obj"].footprintTiles, [1, 1]);
        assert.equal(report.files["visual.glb"].triangles, 12);
        await assert.rejects(stat(join(root, "autoexec-ran")), {
          code: "ENOENT",
        });
        const exports = await checkBundle(valid, { exportsOnly: true });
        assert.equal(exports.ok, true, JSON.stringify(exports));
        assert.equal(exports.sourceScene, "not-checked");
        assert.equal(Object.hasOwn(exports.files, "building_ref.blend"), false);
      },
    );
    await t.test(
      "non-grid vertices and unknown material roles fail with codes",
      async () => {
        for (const [name, code] of [
          ["off grid", "MODEL_OFF_GRID"],
          ["missing role", "MODEL_MATERIAL_ROLE"],
        ]) {
          const { exit, report } = await run(["check", join(root, name)]);
          assert.equal(exit, 1, JSON.stringify(report));
          assert.ok(
            report.issues.some((issue) => issue.code === code),
            JSON.stringify(report),
          );
        }
        await writeFile(
          join(valid, "notes.json"),
          JSON.stringify({
            ...notes,
            masses: [{ ...notes.masses[0], floors: 2 }],
          }),
        );
        const { exit, report } = await run(["check", valid]);
        assert.equal(exit, 1);
        assert.ok(
          report.issues.some(({ code }) => code === "MODEL_EAVES"),
          JSON.stringify(report),
        );
      },
    );
    await t.test("views write six ortho frames with unlit albedo", async () => {
      const { exit, report } = await run([
        "views",
        join(valid, "building_ref.blend"),
        "--out",
        join(root, "camera frames"),
        "--preset",
        "3",
      ]);
      assert.equal(exit, 0, JSON.stringify(report));
      assert.equal(report.preset, 3);
      assert.deepEqual(Object.keys(report.files), [
        "n",
        "e",
        "s",
        "w",
        "top",
        "ref",
      ]);
      for (const file of Object.values(report.files)) {
        const png = await decodeImage(file, await readFile(file));
        assert.equal(png.width, blenderViewPixels);
        assert.equal(png.height, blenderViewPixels);
        const center =
          4 *
          (Math.floor(png.height / 2) * png.width + Math.floor(png.width / 2));
        const [red, green, blue] = png.data.subarray(center, center + 3);
        assert.ok(
          red >= 253 && green <= 2 && blue <= 2,
          `Wrong flat albedo in ${file}: ${red},${green},${blue}`,
        );
      }
      await assert.rejects(stat(join(root, "autoexec-ran")), {
        code: "ENOENT",
      });
    });
  },
);
