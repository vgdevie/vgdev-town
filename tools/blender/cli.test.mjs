import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import {
  BUILDING_LOD_BUDGETS,
  GAME_CONSTANTS,
} from "../../packages/shared/constants.ts";
import { runCli as runBuildingCli } from "../building-description/cli.mjs";
import { validateAsset } from "../asset-validator/validate.mjs";
import { runReconstructionCli } from "../building-description/reconstruct.mjs";
import { decodeImage } from "../building-description/validate.mjs";
import { checkBundle, runScript } from "./cli.mjs";

const exec = promisify(execFile);
const cli = join(import.meta.dirname, "cli.mjs");
const { blenderTimeoutMs: timeout, blenderViewPixels } =
  GAME_CONSTANTS.building;

test("mass bounds accept internal base junctions but reject mismatched corners", {
  skip: process.env.BLENDER_PATH ? false : "BLENDER_PATH is not set",
  timeout,
}, async () => {
  await exec(process.env.BLENDER_PATH, [
    "--background", "--factory-startup", "--disable-autoexec",
    "--python-exit-code", "1",
    "--python", join(import.meta.dirname, "fixtures", "mass_bounds_test.py"),
  ], { timeout, windowsHide: true });
});

function readGeometry(glb) {
  const jsonEnd = 20 + glb.readUInt32LE(12);
  const doc = JSON.parse(glb.toString("utf8", 20, jsonEnd));
  const read = (index, stride) => {
    const { bufferView, count } = doc.accessors[index];
    const start = jsonEnd + 8 + doc.bufferViews[bufferView].byteOffset;
    return Array.from({ length: count }, (_, vertex) =>
      Array.from({ length: stride }, (_, axis) =>
        glb.readFloatLE(start + 4 * (vertex * stride + axis)),
      ),
    );
  };
  return { doc, read };
}

function wallPixel(geometry, lod, image, point, wall) {
  const { doc, read } = geometry;
  const parent = doc.nodes.find(({ name }) => name === `LOD${lod}`);
  const primitive = parent.children
    .flatMap((i) => doc.meshes[doc.nodes[i].mesh].primitives)
    .find((item) => item.attributes.TEXCOORD_0 !== undefined);
  const positions = read(primitive.attributes.POSITION, 3);
  const uvs = read(primitive.attributes.TEXCOORD_0, 2);
  const cross = ([x, y], [u, v]) => x * v - y * u;
  const project =
    typeof wall === "number"
      ? (p) => p.filter((_, i) => i !== wall)
      : ([x, y, z]) => [wall[0] * x + wall[1] * z, y];
  const depth =
    typeof wall === "number"
      ? (p) => p[wall]
      : ([x, , z]) => wall[1] * x - wall[0] * z;
  for (let i = 0; i < positions.length; i += 3) {
    const vertices = positions
      .slice(i, i + 3)
      .map((p) =>
        p.map(
          (v, axis) =>
            (axis === 0 ? -v : v) / GAME_CONSTANTS.grid.metersPerPixel,
        ),
      );
    if (!vertices.every((p) => Math.abs(depth(p) - depth(point)) < 1e-8))
      continue;
    const [a, b, c] = vertices;
    const offset = (p) => project(p.map((v, j) => v - a[j]));
    const ab = offset(b);
    const ac = offset(c);
    const ap = offset(point);
    const area = cross(ab, ac);
    const wb = cross(ap, ac) / area;
    const wc = cross(ab, ap) / area;
    const weights = [1 - wb - wc, wb, wc];
    if (!weights.every((w) => w >= -1e-8)) continue;
    const [u, v] = uvs[i].map((_, j) =>
      weights.reduce((sum, w, k) => sum + w * uvs[i + k][j], 0),
    );
    const start =
      4 *
      (Math.floor(v * image.height) * image.width +
        Math.floor(u * image.width));
    return [...image.data.subarray(start, start + 3)];
  }
  throw new Error(`No LOD${lod} wall triangle at ${point}.`);
}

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

test("run rejects scripts outside a workspace blender folder", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "vgdev run scripts "));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(join(workspace, "school", "blender"), { recursive: true });
  await mkdir(join(workspace, "school", "other"), { recursive: true });
  for (const file of [
    join(workspace, "school", "other", "model.py"),
    join(workspace, "school", "blender", "model.txt"),
    join(workspace, "model.py"),
  ]) {
    await writeFile(file, "print('never')\n");
    await assert.rejects(runScript(file, [], { workspace }), {
      code: "BLENDER_SCRIPT_LOCATION",
    });
  }
  await assert.rejects(
    runScript(join(workspace, "school", "blender", "missing.py"), [], {
      workspace,
    }),
    { code: "BLENDER_SCRIPT_LOCATION" },
  );
  await assert.rejects(
    stat(join(workspace, "school", "blender", "runs.jsonl")),
    { code: "ENOENT" },
  );
});

test(
  "run executes a workspace script in its blender folder and journals it",
  {
    skip: process.env.BLENDER_PATH ? false : "BLENDER_PATH is not set",
    timeout: 3 * timeout,
  },
  async (t) => {
    const workspace = await mkdtemp(join(tmpdir(), "vgdev run scripts "));
    t.after(() => rm(workspace, { recursive: true, force: true }));
    const folder = join(workspace, "school", "blender");
    await mkdir(join(folder, "scripts"), { recursive: true });
    const good = join(folder, "scripts", "make.py");
    await writeFile(
      good,
      "import sys, pathlib\npathlib.Path('made.txt').write_text(sys.argv[sys.argv.index('--') + 1])\n",
    );
    const bad = join(folder, "broken.py");
    await writeFile(bad, "raise RuntimeError('model failed')\n");
    const made = await runScript(good, ["a b"], { workspace });
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(await readFile(join(folder, "made.txt"), "utf8"), "a b");
    const failed = await runScript(bad, [], { workspace });
    assert.equal(failed.ok, false);
    assert.equal(failed.exit, 1);
    assert.equal(failed.issues[0].code, "BLENDER_SCRIPT_FAILED");
    assert.match(failed.issues[0].message, /model failed/);
    const journal = (await readFile(join(folder, "runs.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      journal.map(({ script, args, exit }) => [script, args, exit]),
      [
        ["scripts/make.py", ["a b"], 0],
        ["broken.py", [], 1],
      ],
    );
    assert.match(journal[0].sha256, /^[0-9a-f]{64}$/);
  },
);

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
    for (const name of ["valid", "off grid", "missing role", "over budget"]) {
      await writeFile(
        join(root, name, "notes.json"),
        JSON.stringify(
          name === "over budget"
            ? { ...notes, details: [{ kind: "roof_unit" }] }
            : notes,
        ),
      );
    }
    const polygonFixtures = {
      triangle: {
        polygon_m: [[0, 0], [10, 0], [5, 7.5]],
      },
      "octagonal pyramid": {
        polygon_m: [
          [2.8125, 0], [7.1875, 0], [10, 2.8125], [10, 7.1875],
          [7.1875, 10], [2.8125, 10], [0, 7.1875], [0, 2.8125],
        ],
        roof: { type: "pyramid", pitch: "1:1" },
      },
      "free roof": {
        polygon_m: [
          [2.8125, 0], [7.1875, 0], [10, 2.8125], [10, 7.1875],
          [7.1875, 10], [2.8125, 10], [0, 7.1875], [0, 2.8125],
        ],
        roof: { type: "free", pitch: "1:1" },
      },
      "tilted wall": {
        polygon_m: [[1.25, 1.25], [6.25, 1.25], [6.25, 6.25], [1.25, 6.25]],
      },
      "rotated 30": {
        polygon_m: [[2.5, 1.25], [6.875, 3.75], [5.625, 5.9375], [1.25, 3.4375]],
      },
      "L wing": {
        polygon_m: [[0, 0], [5, 0], [5, 2.5], [7.5, 5], [5.625, 6.875], [3.125, 4.375], [0, 4.375]],
      },
      "acute angle": {
        polygon_m: [[5, 0], [6.25, 10], [3.75, 10]],
      },
      "short wall": {
        polygon_m: [[0, 0], [0.9, 0], [0.9, 5], [0, 5]],
      },
    };
    for (const [name, { polygon_m, roof = { type: "flat" } }] of Object.entries(
      polygonFixtures,
    )) {
      const xs = polygon_m.map(([x]) => x);
      const ys = polygon_m.map(([, y]) => y);
      await writeFile(
        join(root, name, "notes.json"),
        JSON.stringify({
          ...notes,
          materials: ["octagonal pyramid", "rotated 30"].includes(name)
            ? [...notes.materials, { role: "roof", hex: "#ff0000" }]
            : notes.materials,
          masses: [
            {
              name: "main",
              polygon_m,
              bbox_m: [
                Math.min(...xs),
                Math.min(...ys),
                Math.max(...xs) - Math.min(...xs),
                Math.max(...ys) - Math.min(...ys),
              ],
              floors: 1,
              roof,
            },
          ],
        }),
      );
    }
    const valid = join(root, "valid");
    const facade = join(root, "facade");
    await writeFile(
      join(facade, "notes.json"),
      JSON.stringify({
        ...notes,
        masses: [{ ...notes.masses[0], bbox_m: [0.625, 0.625, 5, 7.5] }],
        materials: [
          ...notes.materials,
          { role: "glass", hex: "#0000da" },
          { role: "wall_accent", hex: "#00ff00" },
        ],
        details: [{ kind: "window" }],
      }),
    );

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
      "polygon masses accept triangles, pyramids, rotated walls, and L wings",
      async () => {
        for (const [name, lod2] of Object.entries({
          triangle: 8,
          "octagonal pyramid": 28,
          "free roof": 28,
          "rotated 30": 12,
          "L wing": 24,
        })) {
          const { exit, report } = await run(["check", join(root, name)]);
          assert.equal(exit, 0, `${name}: ${JSON.stringify(report)}`);
          assert.deepEqual(report.issues, [], name);
          const out = join(root, `adapted ${name}`);
          const adapted = await run(["adapt", join(root, name), "--out", out]);
          assert.equal(
            adapted.exit,
            0,
            `${name}: ${JSON.stringify(adapted.report)}`,
          );
          assert.equal(adapted.report.lods[2].tris, lod2, name);
          assert.equal(
            adapted.report.lods[1].tris,
            report.files["visual.glb"].triangles,
            name,
          );
          assert.ok(
            !adapted.report.warnings.some(({ code }) => code === "MODEL_UV_REPROJECTED"),
            name,
          );
          const path = join(out, "model.glb");
          const glb = await readFile(path);
          const { doc, read } = readGeometry(glb);
          const { attributes } = doc.meshes.at(-1).primitives[0];
          const points = read(attributes.POSITION, 3);
          const outline = new Set(points.map(([x, , z]) => `${-x},${z}`));
          const polygon = polygonFixtures[name].polygon_m;
          assert.deepEqual(outline, new Set(polygon.map(([x, z]) => `${x},${z}`)), name);
          if (name === "octagonal pyramid")
            assert.equal(
              Math.max(...points.map(([, y]) => y)),
              4.6875,
              "mean roof height snapped to the grid",
            );
          if (name === "octagonal pyramid" || name === "rotated 30") {
            const image = await decodeImage(
              "albedo.png",
              await readFile(join(out, "albedo.png")),
            );
            const toPixels = (v) => v / GAME_CONSTANTS.grid.metersPerPixel;
            for (const edge of [0, 1]) {
              const [x0, z0] = polygon[edge].map(toPixels);
              const [x1, z1] = polygon[edge + 1].map(toPixels);
              const length = Math.hypot(x1 - x0, z1 - z0);
              const wall = [(x1 - x0) / length, (z1 - z0) / length];
              for (let y = 2; y < 8; y++) {
                for (let x = 1; x < 7; x++) {
                  const position = [
                    x0 + wall[0] * (x + 0.5),
                    y + 0.5,
                    z0 + wall[1] * (x + 0.5),
                  ];
                  const [red, , blue] = wallPixel(
                    { doc, read }, 0, image, position, wall,
                  );
                  assert.equal(
                    blue > red,
                    x >= 2 && x < 6 && y >= 3 && y < 7,
                    `${name}, wall ${edge}, texel ${x},${y}`,
                  );
                }
              }
            }
          }
          if (name === "rotated 30") {
            const { TEXCOORD_0: accessor } = doc.meshes[0].primitives[0].attributes;
            const { bufferView } = doc.accessors[accessor];
            const offset = 28 + glb.readUInt32LE(12) + doc.bufferViews[bufferView].byteOffset;
            glb.writeFloatLE(glb.readFloatLE(offset) + 0.01, offset);
            await writeFile(path, glb);
            const invalid = await validateAsset(out);
            assert.ok(
              invalid.errors.some(({ code }) => code === "MODEL_UV_GRID"),
              JSON.stringify(invalid.errors),
            );
          }
        }
      },
    );
    await t.test(
      "accepts a 20×20 polygonal parcel and reports oversized notes without assuming rectangular walls",
      async () => {
        const directory = join(root, "triangle");
        const path = join(directory, "notes.json");
        const original = JSON.parse(await readFile(path, "utf8"));
        try {
          await writeFile(
            path,
            JSON.stringify({ ...original, footprint_tiles: [20, 20] }),
          );
          const accepted = await checkBundle(directory, { exportsOnly: true });
          assert.equal(accepted.ok, true, JSON.stringify(accepted));
          assert.deepEqual(accepted.files["shape.obj"].footprintTiles, [20, 20]);

          await writeFile(
            path,
            JSON.stringify({ ...original, footprint_tiles: [21, 20] }),
          );
          const rejected = await checkBundle(directory, { exportsOnly: true });
          assert.equal(rejected.ok, false);
          assert.deepEqual(
            rejected.issues.map(({ code }) => code),
            ["MODEL_NOTES"],
          );
          assert.match(rejected.issues[0].message, /\/footprint_tiles\/0.*20/);
        } finally {
          await writeFile(path, JSON.stringify(original));
        }
      },
    );
    await t.test(
      "acute polygons and subminimum walls report their specific codes",
      async () => {
        for (const [name, code] of [
          ["acute angle", "MODEL_SLIVER"],
          ["short wall", "MODEL_WALL_SHORT"],
          ["tilted wall", "MODEL_WALL_TILT"],
        ]) {
          const { exit, report } = await run(["check", join(root, name)]);
          assert.equal(exit, 1, `${name}: ${JSON.stringify(report)}`);
          assert.ok(
            report.issues.some((issue) => issue.code === code),
            JSON.stringify(report),
          );
        }
      },
    );
    await t.test(
      "triangle-budget failures report counts by object and material",
      async () => {
        const { exit, report } = await run([
          "check",
          join(root, "over budget"),
        ]);
        assert.equal(exit, 1, JSON.stringify(report));
        const issue = report.issues.find(
          ({ code, file }) =>
            code === "MODEL_TRIANGLES" && file === "visual.glb",
        );
        assert.ok(issue, JSON.stringify(report));
        assert.match(issue.message, /SHAPE=12/);
        assert.match(issue.message, /DETAILS=2488/);
        assert.match(issue.message, /wall_main=2500/);
        assert.deepEqual(report.files["visual.glb"].trianglesByObject, {
          DETAILS: 2488,
          SHAPE: 12,
        });
        assert.deepEqual(report.files["visual.glb"].trianglesByMaterial, {
          wall_main: 2500,
        });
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
        const adapted = await run([
          "adapt",
          join(root, "off grid"),
          "--out",
          join(root, "rejected"),
        ]);
        assert.equal(adapted.exit, 1);
        assert.ok(
          adapted.report.issues.some(({ code }) => code === "MODEL_OFF_GRID"),
        );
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
    await t.test(
      "adapt emits palette pixels and one texel per projected pixel",
      async () => {
        await writeFile(join(valid, "notes.json"), JSON.stringify(notes));
        const out = join(root, "adapted");
        const { exit, report } = await run(["adapt", valid, "--out", out]);
        assert.equal(exit, 0, JSON.stringify(report));
        assert.deepEqual(
          report.warnings.map(({ code }) => code),
          ["MODEL_NO_GLASS"],
        );
        const mask = await decodeImage(
          "emissive.png",
          await readFile(join(out, "emissive.png")),
        );
        assert.ok(!mask.data.some((value, i) => i % 4 === 0 && value > 0));
        assert.deepEqual(
          report.lods.map(({ tris }) => tris),
          [12, 12, 12],
        );
        const texture = await decodeImage(
          "albedo.png",
          await readFile(join(out, "albedo.png")),
        );
        const palette = await decodeImage(
          "core.png",
          await readFile(
            new URL("../../assets/palette/core.png", import.meta.url),
          ),
        );
        const rgba = (data) =>
          new Set(
            Array.from({ length: data.length / 4 }, (_, i) =>
              data.subarray(i * 4, i * 4 + 4).join(","),
            ),
          );
        const colors = rgba(texture.data);
        const core = rgba(palette.data);
        assert.ok([...colors].every((color) => core.has(color)));
        assert.ok(
          colors.size > 2,
          "flat red is quantized and textured, plus atlas background",
        );
        const glb = await readFile(join(out, "model.glb"));
        const { doc, read } = readGeometry(glb);
        const primitive = doc.meshes[0].primitives[0];
        const positions = read(primitive.attributes.POSITION, 3);
        const uv = read(primitive.attributes.TEXCOORD_0, 2);
        for (let i = 0; i < positions.length; i += 3) {
          const spans = positions[i].map(
            (_, axis) =>
              Math.abs(positions[i + 1][axis] - positions[i][axis]) /
              GAME_CONSTANTS.grid.metersPerPixel,
          );
          const expected = Math.hypot(...spans);
          const actual = Math.hypot(
            (uv[i + 1][0] - uv[i][0]) * texture.width,
            (uv[i + 1][1] - uv[i][1]) * texture.height,
          );
          assert.ok(Math.abs(expected - actual) < 0.0001);
        }
      },
    );
    await t.test(
      "model reconstruction preserves the declared lot and offset through every LOD",
      async () => {
        const directory = join(root, "offset parcel");
        const footprint = [3, 2];
        const notesPath = join(directory, "notes.json");
        const parcelNotes = JSON.parse(await readFile(notesPath, "utf8"));
        const checked = await checkBundle(directory);
        assert.equal(checked.ok, true, JSON.stringify(checked));
        for (const file of ["shape.obj", "visual.glb", "building_ref.blend"])
          assert.deepEqual(checked.files[file].footprintTiles, footprint);

        const bundle = join(root, "parcel.zip");
        const workspace = join(root, "workspace");
        const diagnostics = [];
        let response = "";
        const io = {
          stdout: {
            write: (text) => {
              response += text;
            },
          },
          stderr: { write: (text) => diagnostics.push(text) },
        };
        const init = (...args) =>
          runReconstructionCli(
            [
              "reconstruct",
              "init",
              "parcel",
              "--bundle",
              bundle,
              "--json",
              ...args,
            ],
            io,
            { workspace },
          );
        assert.equal(await init("--hint", '{"footprint_tiles":[1,1]}'), 1);
        assert.equal(JSON.parse(response).errors[0].code, "MODEL_FOOTPRINT");
        response = "";
        assert.equal(await init(), 0, response);
        const { source, shape } = JSON.parse(response);
        assert.deepEqual(source.hints.footprint_tiles, footprint);
        assert.deepEqual(source.shape.footprint_tiles, footprint);
        assert.deepEqual(shape.bounds_px, [20, 28, 16, 24]);

        const folder = join(workspace, "parcel");
        const description = join(folder, "desc_v1.json");
        const draft = JSON.parse(await readFile(description, "utf8"));
        assert.deepEqual(draft.footprint_tiles, footprint);
        const out = join(folder, "build");
        assert.equal(
          await runBuildingCli(["build", description, out], io),
          0,
          diagnostics.join(""),
        );
        const asset = JSON.parse(
          await readFile(join(out, "asset.json"), "utf8"),
        );
        assert.deepEqual(asset.footprint_tiles, footprint);
        const { doc, read } = readGeometry(
          await readFile(join(out, "model.glb")),
        );
        for (const name of ["LOD0", "LOD1", "LOD2"]) {
          const positions = doc.nodes
            .find((node) => node.name === name)
            .children.flatMap((id) =>
              doc.meshes[doc.nodes[id].mesh].primitives.flatMap(
                ({ attributes }) => read(attributes.POSITION, 3),
              ),
            );
          const x = positions.map(([value]) => -value);
          const z = positions.map(([, , value]) => value);
          assert.deepEqual(
            [Math.min(...x), Math.min(...z), Math.max(...x), Math.max(...z)],
            [6.25, 8.75, 11.25, 16.25],
            name,
          );
        }

        for (const [invalidNotes, expectedMessage] of [
          [{ ...parcelNotes, footprint_tiles: [3, 1] }, /16\.25.*3×1/],
          [
            {
              ...parcelNotes,
              masses: [{ ...parcelNotes.masses[0], bbox_m: [5, 8.75, 5, 7.5] }],
            },
            /6\.25.*bbox_m bounds \[5, 8\.75\]/,
          ],
        ]) {
          await writeFile(notesPath, JSON.stringify(invalidNotes));
          const invalid = await checkBundle(directory, { exportsOnly: true });
          assert.equal(invalid.ok, false);
          assert.match(
            invalid.issues.find(
              ({ code, file }) =>
                code === "MODEL_FOOTPRINT" && file === "shape.obj",
            )?.message ?? "",
            expectedMessage,
          );
        }
      },
    );
    await t.test(
      "texture roles are informational, but used roles must be declared",
      async () => {
        const directory = join(root, "color windows");
        const glass = { role: "glass", hex: "#0000ff" };
        await writeFile(
          join(directory, "notes.json"),
          JSON.stringify({
            ...notes,
            materials: [glass],
          }),
        );
        const invalid = await checkBundle(directory);
        assert.equal(invalid.ok, false);
        assert.ok(
          invalid.issues.some(
            ({ code, message }) =>
              code === "MODEL_MATERIAL_NOTES" && message.includes("wall_main"),
          ),
        );
      },
    );
    for (const [name, expected] of [
      ["color windows", [255, 255, 0, 255, 0]],
      ["emissive windows", [0, 0, 255, 0, 0]],
    ]) {
      await t.test(
        `adapt lights only the expected texels: ${name}`,
        async () => {
          const directory = join(root, name);
          await writeFile(
            join(directory, "notes.json"),
            JSON.stringify({
              ...notes,
              materials: [
                ...notes.materials,
                { role: "glass", hex: "#0000ff" },
                { role: "glass", hex: "#00ff00" },
              ],
            }),
          );
          const checked = await checkBundle(directory);
          assert.equal(checked.ok, true, JSON.stringify(checked));
          assert.deepEqual(checked.files["visual.glb"].textureRoles, ["glass"]);
          const out = join(root, `adapted ${name}`);
          const { exit, report } = await run([
            "adapt",
            directory,
            "--out",
            out,
          ]);
          assert.equal(exit, 0, JSON.stringify(report));
          assert.deepEqual(report.warnings.map(({ code }) => code), ["MODEL_UV_REPROJECTED"]);
          const geometry = readGeometry(await readFile(join(out, "model.glb")));
          const mask = await decodeImage(
            "emissive.png",
            await readFile(join(out, "emissive.png")),
          );
          assert.deepEqual(
            [1.5, 4.5, 8.5, 11.5, 14.5].map(
              (x) => wallPixel(geometry, 0, mask, [x, 5.5, 0], 2)[0],
            ),
            expected,
          );
        },
      );
    }
    await t.test("adapt keeps textured light frames distinct from walls and glass", async () => {
      const directory = join(root, "light frame");
      await writeFile(
        join(directory, "notes.json"),
        JSON.stringify({
          ...notes,
          materials: [
            { role: "wall_main", hex: "#f3dfbc" },
            { role: "frame", hex: "#fff6df" },
            { role: "glass", hex: "#0000ff" },
          ],
        }),
      );
      const out = join(root, "adapted light frame");
      const { exit, report } = await run(["adapt", directory, "--out", out]);
      assert.equal(exit, 0, JSON.stringify(report));
      const geometry = readGeometry(await readFile(join(out, "model.glb")));
      const albedo = await decodeImage("albedo.png", await readFile(join(out, "albedo.png")));
      const mask = await decodeImage("emissive.png", await readFile(join(out, "emissive.png")));
      const sample = (image, x) => wallPixel(geometry, 0, image, [x, 5.5, 0], 2);
      const wall = sample(albedo, 1.5);
      const frame = sample(albedo, 4.5);
      assert.ok(frame.every((channel, i) => channel > wall[i]), `${wall} vs ${frame}`);
      assert.deepEqual(
        [1.5, 4.5, 8.5, 11.5, 14.5].map((x) => sample(mask, x)[0]),
        [0, 0, 255, 0, 0],
      );
    });
    await t.test("adapt preserves different roof materials across sections", async () => {
      const directory = join(root, "roof sections");
      await writeFile(
        join(directory, "notes.json"),
        JSON.stringify({
          ...notes,
          footprint_tiles: [2, 1],
          masses: [
            notes.masses[0],
            {
              ...notes.masses[0],
              name: "wing",
              bbox_m: [7.5, 0, 5, 7.5],
              floors: 2,
            },
          ],
          materials: [
            ...notes.materials,
            { role: "roof", hex: "#00ff00", where: "main" },
            { role: "roof", hex: "#0000ff", where: "wing" },
          ],
        }),
      );
      const checked = await checkBundle(directory);
      assert.equal(checked.ok, true, JSON.stringify(checked));
      assert.deepEqual(checked.files["visual.glb"].materialRoles, [
        "roof",
        "wall_main",
      ]);
      assert.equal(checked.files["visual.glb"].trianglesByMaterial["roof.001"], 2);

      const out = join(root, "adapted sections");
      const { exit, report } = await run(["adapt", directory, "--out", out]);
      assert.equal(exit, 0, JSON.stringify(report));
      assert.deepEqual(report.lods.map(({ tris }) => tris), [24, 24, 24]);
      const geometry = readGeometry(await readFile(join(out, "model.glb")));
      const albedo = await decodeImage(
        "albedo.png",
        await readFile(join(out, "albedo.png")),
      );
      const green = ([r, g, b]) => g > Math.max(r, b);
      const blue = ([r, g, b]) => b > Math.max(r, g);
      assert.ok(green(wallPixel(geometry, 0, albedo, [6.5, 10, 8.5], 1)));
      assert.ok(blue(wallPixel(geometry, 0, albedo, [30.5, 20, 8.5], 1)));

      const { doc, read } = geometry;
      const lod1 = doc.nodes.find(({ name }) => name === "LOD1");
      const { attributes } = lod1.children
        .flatMap((id) => doc.meshes[doc.nodes[id].mesh].primitives)
        .find(({ attributes }) => attributes.COLOR_0 !== undefined);
      const positions = read(attributes.POSITION, 3);
      const colors = read(attributes.COLOR_0, 4);
      for (const [height, hasColor] of [[3.125, green], [6.25, blue]]) {
        const roof = colors.filter((_, i) => positions[i][1] === height);
        assert.equal(roof.length, 6);
        assert.ok(roof.every(hasColor));
      }
    });
    await t.test(
      "adapt bakes facade details without bleeding through walls",
      async () => {
        const out = join(root, "adapted facade");
        const checked = await checkBundle(facade);
        assert.equal(checked.ok, true, JSON.stringify(checked));
        const { exit, report } = await run(["adapt", facade, "--out", out]);
        assert.equal(exit, 0, JSON.stringify(report));
        const geometry = readGeometry(await readFile(join(out, "model.glb")));
        const load = async (file) =>
          decodeImage(file, await readFile(join(out, file)));
        const close = await load("albedo.png");
        const distant = await load("lod1_facade.png");
        const mask = await load("emissive.png");
        const paletteColor = (image, lod, point, axis, expected) => {
          const rgb = wallPixel(geometry, lod, image, point, axis);
          assert.equal(expected(rgb), true, `LOD${lod} at ${point}: ${rgb}`);
        };
        const blue = ([r, g, b]) => b > Math.max(r, g);
        const green = ([r, g, b]) => g > Math.max(r, b);
        const red = ([r, g, b]) => r > Math.max(g, b);
        const yellow = ([r, g, b]) => Math.min(r, g) > b && g > r / 2;
        for (const [lod, image] of [
          [0, close],
          [1, distant],
        ]) {
          paletteColor(image, lod, [5.5, 6.5, 2], 2, blue);
          paletteColor(image, lod, [13.5, 6.5, 2], 2, blue);
          paletteColor(image, lod, [5.5, 2.5, 2], 2, green);
          paletteColor(image, lod, [5.5, 6.5, 26], 2, red);
          paletteColor(image, lod, [13.5, 6.5, 26], 2, yellow);
        }
        paletteColor(mask, 0, [5.5, 6.5, 2], 2, ([r]) => r === 255);
        paletteColor(mask, 0, [5.5, 6.5, 26], 2, ([r]) => r === 0);
        paletteColor(close, 0, [18, 6.5, 12.5], 0, yellow);
        paletteColor(distant, 1, [18, 6.5, 12.5], 0, green);
        assert.equal(
          checked.files["visual.glb"].triangles - report.lods[0].tris,
          6,
        );
        assert.deepEqual(
          report.lods.map(({ tris }) => tris),
          [20, 12, 12],
        );
        const divisor = BUILDING_LOD_BUDGETS.lod1TextureDivisor;
        assert.deepEqual(
          [distant.width * divisor, distant.height * divisor],
          [close.width, close.height],
        );
        const again = join(root, "adapted facade again");
        assert.equal((await run(["adapt", facade, "--out", again])).exit, 0);
        for (const file of [
          "model.glb",
          "albedo.png",
          "lod1_facade.png",
          "emissive.png",
        ])
          assert.deepEqual(
            await readFile(join(again, file)),
            await readFile(join(out, file)),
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
    await t.test(
      "bake-facades writes four stylized images at the description pixel scale",
      async () => {
        const masses = join(root, "shape.json");
        await writeFile(
          masses,
          JSON.stringify({
            bounds_px: [0, 0, 16, 24],
            masses: [
              {
                id: "main",
                rect_px: [0, 0, 16, 24],
                floors: 1,
                floor_height_px: 10,
                ground_floor_height_px: 10,
              },
            ],
          }),
        );
        const out = join(root, "baked-facades");
        const { exit, report } = await run([
          "bake-facades",
          valid,
          "--masses",
          masses,
          "--out",
          out,
        ]);
        assert.equal(exit, 0, JSON.stringify(report));
        assert.deepEqual(
          report.facades.map(({ mass, side, width_px, height_px }) => [
            mass,
            side,
            width_px,
            height_px,
          ]),
          [
            ["main", "n", 16, 10],
            ["main", "e", 24, 10],
            ["main", "s", 16, 10],
            ["main", "w", 24, 10],
          ],
        );
        const manifest = JSON.parse(
          await readFile(join(out, "facades.json"), "utf8"),
        );
        assert.equal(manifest.schema, "baked-facades/1");
        for (const facade of manifest.facades) {
          const image = await decodeImage(
            facade.file,
            await readFile(join(out, facade.file)),
          );
          assert.deepEqual(
            [image.width, image.height],
            [facade.width_px, facade.height_px],
          );
        }
      },
    );
  },
);
