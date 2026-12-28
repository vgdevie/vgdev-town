import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import {
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipWriter,
} from "@zip.js/zip.js/index-native.js";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";
import {
  modelMassSummary,
  runReconstructionCli,
} from "./reconstruct.mjs";
import { runCli as runBuildingCli } from "./cli.mjs";
import { parseReferenceNotes, referenceColorWarning } from "./reference-notes.mjs";
import { shapeLockIssues } from "./shape-sketch.mjs";
import { encodeIndexedPng } from "./indexed-png.mjs";
import { validateBuildingDescription } from "./validate.mjs";

const description = new URL("./fixtures/valid.json", import.meta.url);
const views = ["e.png", "n.png", "ref.png", "s.png", "top.png", "w.png"];
const exec = promisify(execFile);

async function setup(t, aspects = [], { bakeFacades } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "building-reconstruction-"));
  t.after(() => rm(dir, { recursive: true }));
  const reference = join(dir, "front.png");
  const bytes = PNG.sync.write(new PNG({ width: 120, height: 100 }));
  await writeFile(reference, bytes);
  const draft = join(dir, "draft.json");
  await writeFile(draft, await readFile(description));
  const workspace = join(dir, "workspace", "buildings");
  const folder = join(workspace, "sample");
  const taskRoot = join(dir, "task-root");
  const taskDirectory = join(taskRoot, "docs", "tasks", "C-buildings");
  const taskFile = join(taskDirectory, "C-29.md");
  await mkdir(taskDirectory, { recursive: true });
  await writeFile(taskFile, '---\nid: "C-29"\nstatus: "todo"\n---\n\n# C-29\n');
  const assets = join(dir, "assets", "buildings");
  const examples = join(dir, "examples");
  const calls = [];
  const cameraCalls = [];
  async function renderVisual(visual, alpha = 45) {
    if (!visual) return {};
    await mkdir(visual.directory, { recursive: true });
    const cameras = {};
    for (const [view, angle] of Object.entries({
      ref: alpha,
      n: 90,
      e: 0,
      s: -90,
      w: 180,
    })) {
      await writeFile(join(visual.directory, `${view}.png`), bytes);
      cameras[view] = {
        alpha: (angle * Math.PI) / 180,
        beta: Math.PI / 3,
        viewHeight: 10,
      };
    }
    return { visualCameras: cameras };
  }
  const render = async (desc, renders, asset, measure, camera, visual) => {
    calls.push({
      description: basename(desc),
      measure,
      ...(camera && { camera: camera.number }),
    });
    await mkdir(renders, { recursive: true });
    const diagnostics = [];
    assert.equal(
      await runBuildingCli(["build", desc, asset], {
        stdout: { write() {} },
        stderr: { write: (line) => diagnostics.push(line) },
      }),
      0,
      diagnostics.join(""),
    );
    for (const view of views) await writeFile(join(renders, view), bytes);
    return {
      buildMs: 1,
      renderMs: 2,
      silhouetteAspect: aspects.shift(),
      farViewHeights: [240, 640],
      ...(await renderVisual(visual, camera?.alphaDegrees)),
    };
  };
  const renderSheet = async (_desc, output, presets) => {
    assert.equal(presets.length, 8);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, bytes);
  };
  const renderPreset = async (
    _desc,
    output,
    preset,
    _asset,
    measure,
    visual,
  ) => {
    cameraCalls.push({ preset: preset.number, measure });
    await writeFile(output, bytes);
    return {
      buildMs: 3,
      renderMs: 4,
      silhouetteAspect: 1,
      ...(await renderVisual(visual, preset.alphaDegrees)),
    };
  };
  async function run(...args) {
    let stdout = "";
    const code = await runReconstructionCli(
      [...args, "--json"],
      {
        stdout: {
          write: (text) => {
            stdout += text;
          },
        },
      },
      {
        workspace,
        taskRoot,
        render,
        renderSheet,
        renderPreset,
        bakeFacades,
        assets,
        examples,
      },
    );
    return { code, ...JSON.parse(stdout) };
  }
  const init = (...args) =>
    run("reconstruct", "init", "sample", "--image", reference, ...args);
  const initialize = () => init();
  const step = (...args) =>
    run("reconstruct", "step", "sample", "--desc", draft, ...args);
  const read = async (...path) =>
    JSON.parse(await readFile(join(folder, ...path), "utf8"));
  return {
    assets,
    bytes,
    calls,
    cameraCalls,
    draft,
    dir,
    examples,
    folder,
    init,
    taskFile,
    taskRoot,
    initialize,
    read,
    run,
    step,
  };
}

async function writeZip(path, entries) {
  const zip = new ZipWriter(new Uint8ArrayWriter(), {
    useWebWorkers: false,
    useCompressionStream: false,
    level: 0,
  });
  for (const [file, bytes, options] of entries)
    await zip.add(file, bytes && new Uint8ArrayReader(bytes), options);
  await writeFile(path, await zip.close());
  return path;
}

const zipNotes = (notes) =>
  Buffer.from(JSON.stringify({ schema: "building-ref-notes/1", ...notes }));

test("model mass summaries retain polygon outlines and rectangular bounds", () => {
  const [triangle, rectangle] = modelMassSummary({
    masses: [
      {
        name: "triangle",
        bbox_m: [0, 0, 10, 7.5],
        polygon_m: [[0, 0], [10, 0], [5, 7.5]],
        floors: 1,
        roof: { type: "flat" },
      },
      {
        name: "rectangle",
        bbox_m: [0.625, 0.625, 5, 7.5],
        polygon_m: [[0.625, 0.625], [5.625, 0.625], [5.625, 8.125], [0.625, 8.125]],
        floors: 2,
        roof: { type: "flat" },
      },
    ],
  });
  assert.deepEqual(triangle.polygon_px, [[0, 0], [32, 0], [16, 24]]);
  assert.equal(Object.hasOwn(triangle, "rect_px"), false);
  assert.deepEqual(rectangle.rect_px, [2, 2, 16, 24]);
  assert.equal(Object.hasOwn(rectangle, "polygon_px"), false);
});

test(
  "model reconstruction keeps polygon masses on the model route",
  {
    skip: process.env.BLENDER_PATH ? false : "BLENDER_PATH is not set",
    timeout: 3 * GAME_CONSTANTS.building.blenderTimeoutMs,
  },
  async (t) => {
    const { dir, folder, init, read, run } = await setup(t);
    const fixtureRoot = join(dir, "blender fixtures");
    await mkdir(fixtureRoot);
    await exec(
      process.env.BLENDER_PATH,
      [
        "--background",
        "--factory-startup",
        "--disable-autoexec",
        "--python-exit-code",
        "1",
        "--python",
        fileURLToPath(
          new URL("../blender/fixtures/bundle.py", import.meta.url),
        ),
        "--",
        fixtureRoot,
      ],
      { timeout: GAME_CONSTANTS.building.blenderTimeoutMs, windowsHide: true },
    );
    const fixture = join(fixtureRoot, "triangle");
    const notes = {
      schema: "building-ref-notes/1",
      footprint_tiles: [1, 1],
      masses: [
        {
          name: "main",
          bbox_m: [0, 0, 10, 7.5],
          polygon_m: [[0, 0], [10, 0], [5, 7.5]],
          floors: 1,
          roof: { type: "flat" },
        },
      ],
      materials: [{ role: "wall_main", hex: "#ff0000" }],
    };
    const notesPath = join(fixture, "notes.json");
    await writeFile(notesPath, JSON.stringify(notes));
    const bundle = join(dir, "triangle.zip");
    await writeZip(bundle, [
      ["shape.obj", await readFile(join(fixture, "shape.obj"))],
      ["visual.glb", await readFile(join(fixture, "visual.glb"))],
      ["notes.json", await readFile(notesPath)],
    ]);

    const response = await init("--bundle", bundle);
    assert.equal(response.code, 0, JSON.stringify(response.errors));
    assert.equal(response.result.route, "model");
    assert.deepEqual(response.result.shape_gaps, []);
    const shape = await read("shape.json");
    assert.deepEqual(shape.shape_gaps, []);
    assert.deepEqual(shape.masses[0].polygon_px, [
      [0, 0],
      [32, 0],
      [16, 24],
    ]);
    assert.equal(Object.hasOwn(shape.masses[0], "rect_px"), false);

    const built = await run(
      "reconstruct",
      "step",
      "sample",
      "--desc",
      join(folder, "desc_v1.json"),
    );
    assert.equal(built.code, 0, JSON.stringify(built));
    const report = await read("validate", "v1.json");
    assert.deepEqual(report.errors, []);
    assert.deepEqual(
      report.lod.lods.map(({ tris }) => tris),
      [8, 8, 8],
    );
    const gallery = await run("gallery", "sample");
    assert.equal(gallery.code, 0, JSON.stringify(gallery));
    const html = await readFile(gallery.path, "utf8");
    assert.match(html, /<polygon points="0,32 32,32 16,8"/);
    assert.match(html, />56°<\/text>/);
  },
);

test("bundle init applies notes without letting them override shape and preserves the primary image", async (t) => {
  const { dir, folder, bytes, init, read, run } = await setup(t);
  const blend = Buffer.from("opaque scene");
  const packagePath = await writeZip(join(dir, "bundle.zip"), [
    ["School/", undefined, { directory: true }],
    [
      "School/SHAPE.OBJ",
      await readFile(new URL("./fixtures/shape-l-flat.obj", import.meta.url)),
    ],
    ["School/ISO.PNG", bytes],
    ["School/building_ref.blend", blend],
    ["School/extra.png", bytes],
    [
      "School/notes.json",
      zipNotes({
        footprint_tiles: [1, 1],
        main_facade: "s",
        masses: [
          {
            name: "west",
            bbox_m: [0, 0, 10, 20],
            floors: 2,
            roof: { type: "gable" },
            real_floor_height_m: 3.75,
            ground_floor_height_m: 5.2,
          },
        ],
        facades: { s: { bays: [5, 6], notes: "windows", unused: 123 } },
        details: [{ kind: "canopy", side: "s" }, { kind: "ornament" }],
        assumptions: ["The north facade copies the south facade <tag>."],
        approximations: ["The west wing is simplified."],
        materials: [
          { role: "wall", hex: "#000000", where: "Entrances" },
          { role: "wall", hex: "#ffffff", where: "Upper wing" },
        ],
      }),
    ],
  ]);
  const response = await init("--bundle", packagePath);
  assert.equal(response.code, 0, JSON.stringify(response.errors));
  assert.deepEqual(
    response.source.images.map(({ file }) => file),
    ["front.png", "iso.png"],
  );
  assert.deepEqual(response.source.hints.footprint_tiles, [2, 2]);
  assert.equal(response.result.mode, "shape");
  assert.equal(response.result.iterations, 0);
  const shape = await read("shape.json");
  const draft = await read("desc_v1.json");
  assert.deepEqual(draft.masses[0].rect_px, shape.masses[0].rect_px);
  assert.equal(draft.masses[0].floors, 3);
  assert.equal(draft.masses[0].roof.type, "flat");
  assert.equal(draft.masses[0].floor_height_px, 12);
  assert.equal(draft.masses[0].ground_floor_height_px, 16);
  assert.deepEqual(shapeLockIssues(draft, shape), []);
  const changed = structuredClone(draft);
  changed.masses[0].roof.type = "gable";
  assert.deepEqual(
    shapeLockIssues(changed, shape).map(({ path }) => path),
    ["/masses/0/roof/type"],
  );
  assert.deepEqual(draft.facades, {
    n: { inferred: true },
    e: {},
    s: {},
    w: {},
  });
  const hints = await read("notes-hints.json");
  assert.equal(hints.main_facade, "s");
  assert.deepEqual(hints.facades.s, { bays: [5, 6], notes: "windows" });
  assert.deepEqual(hints.details, [
    { kind: "canopy", side: "s", description_field: "details.awning" },
    { kind: "ornament" },
  ]);
  const notesColors = await read("notes-colors.json");
  const { alternates, ...wall } = notesColors.wall;
  assert.deepEqual(wall, {
    hex: "#000000",
    where: "Entrances",
    palette: 96,
    deltaE2000: 13.007074,
  });
  assert.deepEqual(
    alternates.map(({ hex, where }) => ({ hex, where })),
    [{ hex: "#ffffff", where: "Upper wing" }],
  );
  assert.notEqual(wall.palette, alternates[0].palette);
  assert.equal(
    referenceColorWarning("wall", [255, 255, 255], notesColors),
    undefined,
  );
  assert.match(
    referenceColorWarning("wall", [170, 170, 170], notesColors),
    /differs from notes #ffffff/,
  );
  assert.deepEqual(await readdir(join(folder, "input", "bundle")), [
    "iso.png",
    "notes.json",
    "shape.obj",
  ]);
  assert.deepEqual(
    response.bundle.files.find(({ file }) => file.endsWith(".blend")),
    {
      file: "building_ref.blend",
      entry: "School/building_ref.blend",
      size: blend.length,
      sha256: createHash("sha256").update(blend).digest("hex"),
      used: "metadata",
    },
  );
  const log = await readFile(join(folder, "log.md"), "utf8");
  assert.match(log, /Ignored unknown file: School\/extra.png/);
  assert.match(log, /Notes footprint 1×1 differs from shape 2×2/);
  assert.match(log, /notes 2 floor\(s\), gable; shape 3 floor\(s\), flat/);
  const gallery = await run("gallery", "sample");
  const html = await readFile(gallery.path, "utf8");
  assert.match(
    html,
    /Допущения автора модели[\s\S]*&lt;tag&gt;[\s\S]*The west wing is simplified/,
  );
  assert.match(
    html,
    /Предупреждения по пакету[\s\S]*notes 2 floor\(s\), gable/,
  );
});

test("bundle init fills the gameplay draft from notes and drops a bad suggestion only", async (t) => {
  const { dir, bytes, init, read } = await setup(t);
  const mass = { name: "main", bbox_m: [0, 0, 10, 20], floors: 5, roof: { type: "flat" } };
  const bundle = async (name, gameplay) =>
    writeZip(join(dir, name), [
      ["iso.png", bytes],
      ["shape.obj", await readFile(new URL("./fixtures/shape-l-flat.obj", import.meta.url))],
      ["notes.json", zipNotes({ footprint_tiles: [2, 2], masses: [mass], gameplay })],
    ]);
  const response = await init(
    "--bundle",
    await bundle("good.zip", {
      category: "residential/medium",
      income: ["low"],
      growable: false,
      residents: { low: 40 },
    }),
  );
  assert.equal(response.code, 0, JSON.stringify(response.errors));
  const draft = await read("gameplay.json");
  assert.equal(draft.category, "residential/medium");
  assert.equal(draft.floors, 5);
  assert.equal(draft.growable, false);
  assert.deepEqual(draft.income, ["low"]);
  assert.deepEqual(draft.residents, { low: 40 });
  assert.equal(draft.status, "draft");

  const warnings = [];
  const notes = parseReferenceNotes(
    zipNotes({ footprint_tiles: [2, 2], gameplay: { residents: { low: -1 } } }),
    warnings,
  );
  assert.deepEqual(notes.footprint_tiles, [2, 2]);
  assert.equal(notes.gameplay, undefined);
  assert.match(warnings.join(), /Ignored invalid gameplay suggestion/);
});

test("bundle notes discard null heights and unknown detail sides with warnings", async (t) => {
  const { dir, folder, bytes, init, read } = await setup(t);
  const packagePath = await writeZip(join(dir, "bundle.zip"), [
    ["iso.png", bytes],
    ["visual.glb", Buffer.from("invalid glb")],
    [
      "notes.json",
      zipNotes({
        footprint_tiles: [1, 1],
        masses: [
          {
            name: "main",
            bbox_m: [0, 0, 5, 7.5],
            floors: 1,
            roof: { type: "flat" },
            real_floor_height_m: null,
            ground_floor_height_m: null,
          },
        ],
        details: [
          {
            kind: "roof_unit",
            side: "top",
            position_m: [1, 1, 3.125],
            size_m: [1, 1, 1],
          },
        ],
      }),
    ],
  ]);
  const response = await init("--bundle", packagePath);
  assert.notEqual(response.code, 0);
  const result = await read("result.json");
  assert.equal(result.status, "stopped");
  assert.equal(result.route, "model");
  const warnings = (await read("input", "bundle.json")).warnings;
  assert.equal(warnings.length, 3);
  assert.ok(
    warnings.some((warning) =>
      warning.includes("/masses/0/real_floor_height_m"),
    ),
  );
  assert.ok(
    warnings.some((warning) =>
      warning.includes("/masses/0/ground_floor_height_m"),
    ),
  );
  assert.ok(
    warnings.some((warning) =>
      warning.includes('/details/0/side: "top"'),
    ),
  );
  const hints = await read("notes-hints.json");
  assert.equal(Object.hasOwn(hints.details[0], "side"), false);
  await assert.rejects(readFile(join(folder, "desc_v1.json")), {
    code: "ENOENT",
  });
  assert.equal(
    JSON.parse(
      await readFile(join(folder, "input", "bundle", "notes.json"), "utf8"),
    ).masses[0].real_floor_height_m,
    null,
  );
});

test("a failing check for visual.glb stops instead of silently selecting description", async (t) => {
  const { dir, init, read, run } = await setup(t);
  const packagePath = await writeZip(join(dir, "bundle.zip"), [
    [
      "notes.json",
      zipNotes({
        footprint_tiles: [1, 1],
        masses: [
          {
            name: "main",
            bbox_m: [0, 0, 5, 7.5],
            floors: 1,
            roof: { type: "flat" },
          },
        ],
      }),
    ],
    ["visual.glb", Buffer.from("invalid glb")],
  ]);
  const stopped = await init("--bundle", packagePath);
  assert.notEqual(stopped.code, 0);
  assert.match(stopped.errors[0].message, /--route description/);
  const result = await read("result.json");
  assert.equal(result.status, "stopped");
  assert.equal(result.route, "model");
  assert.deepEqual(
    result.route_check.codes,
    [...new Set(stopped.issues.map(({ code }) => code))],
  );
  const described = await run(
    "reconstruct",
    "bundle",
    "sample",
    "--bundle",
    packagePath,
    "--route",
    "description",
  );
  assert.equal(described.code, 0, JSON.stringify(described.errors));
  assert.equal(described.result.route, "description");
  assert.equal(Object.hasOwn(described.result, "route_check"), false);
});

test("images route requires a bundle and records the built package and modeling iterations", async (t) => {
  const { dir, bytes, init, read, run } = await setup(t);
  const max = GAME_CONSTANTS.building.imagesModelingMaxIterations;
  for (const args of [
    ["--route", "images", "--modeling-iterations", "1"],
    ["--route", "model", "--modeling-iterations", "1"],
  ]) {
    assert.equal((await init(...args)).errors[0].code, "ARGUMENT_ERROR");
  }
  assert.equal((await init()).code, 0);
  const packagePath = await writeZip(join(dir, "built.zip"), [
    ["iso.png", bytes],
  ]);
  const attach = (...args) =>
    run("reconstruct", "bundle", "sample", "--bundle", packagePath, ...args);
  for (const iterations of [undefined, "0", String(max + 1), "1.5"]) {
    const response = await attach(
      "--route",
      "images",
      ...(iterations === undefined ? [] : ["--modeling-iterations", iterations]),
    );
    assert.equal(response.errors[0].code, "ARGUMENT_ERROR");
  }
  const response = await attach(
    "--route",
    "images",
    "--modeling-iterations",
    String(max),
  );
  // The package has no exports, so the mandatory Blender check stops the route.
  assert.notEqual(response.code, 0);
  const result = await read("result.json");
  assert.equal(result.route, "images");
  assert.equal(result.bundle_path, packagePath);
  assert.equal(result.modeling_iterations, max);
  await attach("--route", "description");
  const described = await read("result.json");
  assert.equal(described.route, "description");
  assert.equal(Object.hasOwn(described, "bundle_path"), false);
  assert.equal(Object.hasOwn(described, "modeling_iterations"), false);
});

test("unsafe bundles leave no output and a rejected replacement preserves the previous package", async (t) => {
  const { dir, folder, bytes, run } = await setup(t);
  const opts = GAME_CONSTANTS.building;
  const cases = [
    ["traversal", [["../escape.txt", Buffer.from("not written")]]],
    ["absolute", [["C:/outside.txt", Buffer.from("not written")]]],
    ["link", [["link.txt", Buffer.from("iso.png"), { unixMode: 0o120777 }]]],
    ["nested", [["another.zip", Buffer.from("not extracted")]]],
    ["disguised", [["extra.txt", Buffer.from("504b0304", "hex")]]],
    ["duplicate", [["ISO.PNG", bytes]]],
    [
      "too_many",
      Array.from({ length: opts.bundleMaxEntries }, (_, i) => [
        `file${i}.txt`,
        Buffer.from("a"),
      ]),
    ],
    ["ratio", [["extra.txt", Buffer.alloc(64 * 1024), { level: 6 }]]],
    [
      "size",
      [["extra.txt", Buffer.alloc(opts.bundleMaxBytes + 1), { level: 6 }]],
    ],
  ];
  const good = await writeZip(join(dir, "good.zip"), [["iso.png", bytes]]);
  const start = () => run("reconstruct", "init", "sample", "--bundle", good);
  assert.equal((await start()).code, 0);
  const saved = await readFile(join(folder, "input", "bundle.json"));
  for (const [id, entries] of cases) {
    const path = await writeZip(join(dir, `${id}.zip`), [
      ["iso.png", bytes],
      ...entries,
    ]);
    const response = await run("reconstruct", "init", id, "--bundle", path);
    assert.equal(
      response.errors?.[0]?.code,
      "INVALID_BUNDLE",
      JSON.stringify({ id, response }),
    );
    if (id === "size")
      assert.match(response.errors[0].message, /uncompressed size/);
    if (id === "ratio")
      assert.match(response.errors[0].message, /compression ratio/);
    if (id === "too_many")
      assert.match(response.errors[0].message, /file count/);
    assert.deepEqual(await readdir(dirname(folder)), ["sample"]);
    assert.equal(
      (await run("reconstruct", "bundle", "sample", "--bundle", path))
        .errors?.[0]?.code,
      "INVALID_BUNDLE",
    );
    assert.deepEqual(
      await readFile(join(folder, "input", "bundle.json")),
      saved,
    );
  }
});

test("bundle replacement starts a new draft and accepts absent or invalid notes without stale hints", async (t) => {
  const { dir, folder, bytes, read, run, step } = await setup(t);
  const first = await writeZip(join(dir, "first.zip"), [
    ["iso.png", bytes],
    ["notes.json", zipNotes({ footprint_tiles: [2, 2] })],
  ]);
  assert.equal(
    (await run("reconstruct", "init", "sample", "--bundle", first)).code,
    0,
  );
  assert.equal((await step()).code, 0);
  const prior = await read("desc_v1.json");
  const replacement = await writeZip(join(dir, "replacement.zip"), [
    ["notes.json", Buffer.from('{"footprint_tiles":[4,2]}')],
    ["visual.glb", Buffer.from("opaque visual")],
  ]);
  const updated = await run(
    "reconstruct",
    "bundle",
    "sample",
    "--bundle",
    replacement,
    "--route",
    "description",
  );
  assert.equal(updated.code, 0, JSON.stringify(updated.errors));
  assert.equal(updated.version, 2);
  assert.equal(updated.result.status, "stopped");
  assert.deepEqual(updated.source.images, []);
  assert.deepEqual(updated.source.hints, {});
  assert.match(updated.bundle.warnings[0], /schema/);
  assert.deepEqual(await read("desc_v1.json"), prior);
  assert.deepEqual((await read("desc_v2.json")).masses, []);
  for (const file of [
    "notes-hints.json",
    "notes-colors.json",
    join("input", "iso.png"),
  ])
    await assert.rejects(readFile(join(folder, file)), { code: "ENOENT" });
  assert.equal((await run("gallery", "sample")).code, 0);
  const without = await writeZip(join(dir, "without.zip"), [
    ["iso.png", bytes],
  ]);
  assert.deepEqual(
    (await run("reconstruct", "bundle", "sample", "--bundle", without)).bundle
      .warnings,
    [],
  );
});

test("a sampled role warns on notes color drift and approval archives safe files but not the scene", async (t) => {
  const { dir, folder, assets, bytes, draft, init, read, run, step } =
    await setup(t);
  const packagePath = await writeZip(join(dir, "bundle.zip"), [
    ["iso.png", bytes],
    [
      "notes.json",
      zipNotes({ materials: [{ role: "brick_red", hex: "#ffffff" }] }),
    ],
    ["visual.glb", Buffer.from("opaque visual")],
    ["building_ref.blend", Buffer.from("opaque scene")],
  ]);
  const initialized = await init(
    "--bundle",
    packagePath,
    "--route",
    "description",
  );
  assert.equal(initialized.code, 0, JSON.stringify(initialized.errors));
  const building = JSON.parse(await readFile(draft, "utf8"));
  building.colors.brick_red = { sample: "brick" };
  await writeFile(draft, JSON.stringify(building));
  await writeFile(
    join(folder, "evidence_v1.json"),
    JSON.stringify({
      schema: "building-evidence/1",
      images: {
        front: {
          path: "input/front.png",
          sha256: initialized.source.images[0].sha256,
        },
      },
      samples: {
        brick: { image: "front", px: [0, 0], radius: 0, rgb: [0, 0, 0] },
      },
    }),
  );
  const stepped = await step();
  assert.equal(stepped.code, 0, JSON.stringify(stepped.errors));
  const report = await read("validate", "v1.json");
  assert.ok(
    report.warnings.some(
      ({ code, path }) =>
        code === "BUNDLE_COLOR_MISMATCH" && path === "/colors/brick_red",
    ),
  );
  assert.match(
    await readFile(join(folder, "log.md"), "utf8"),
    /brick_red: reference RGB \[0,0,0\] differs from notes #ffffff/,
  );
  const accepted = await run("accept", "sample");
  assert.equal(accepted.code, 0, JSON.stringify(accepted.errors));
  const archived = join(assets, "sample", "input");
  assert.deepEqual(await readdir(archived), [
    "bundle.json",
    "front.png",
    "iso.png",
    "notes.json",
    "source.json",
    "visual.glb",
  ]);
  const manifest = JSON.parse(
    await readFile(join(archived, "bundle.json"), "utf8"),
  );
  assert.equal(
    manifest.files.find(({ file }) => file === "visual.glb").archived_file,
    "visual.glb",
  );
  assert.equal(
    manifest.files.find(({ file }) => file === "building_ref.blend").used,
    "metadata",
  );
});

test("gallery writes local comparisons and distinguishes missing and empty critic reports", async (t) => {
  const { draft, folder, initialize, run, step } = await setup(t);
  await initialize();
  const building = JSON.parse(await readFile(draft, "utf8"));
  building.confidence["facades.n"] = 0.59;
  await writeFile(draft, JSON.stringify(building));
  assert.equal((await step()).code, 0);
  await run(
    "gap",
    "sample",
    "--field",
    "facades.n",
    "--observed",
    "<tag>",
    "--workaround",
    "copy",
    "--impact",
    "low",
  );
  const gallery = await run("gallery");
  assert.deepEqual(gallery.ids, ["sample"]);
  const html = await readFile(gallery.path, "utf8");
  assert.match(
    html,
    /class="comparison"[\s\S]*src="\.\.\/buildings\/sample\/input\/front\.png"[\s\S]*src="\.\.\/buildings\/sample\/renders\/v1\/ref\.png"[\s\S]*Четыре стороны/,
  );
  assert.equal((html.match(/<img /g) ?? []).length, 7);
  assert.match(html, /LOD1<\/figcaption><p class="empty">нет данных/);
  assert.match(html, /LOD2<\/figcaption><p class="empty">нет данных/);
  assert.match(html, /Находки критика<\/h3><p class="empty">нет данных/);
  assert.match(html, /<mark>facades\.n: 0\.59<\/mark>/);
  assert.doesNotMatch(html, /<mark>facades\.e: 0\.6<\/mark>/);
  assert.match(html, /&lt;tag&gt;/);
  assert.doesNotMatch(html, /<tag>|<script/);
  const response = join(folder, "critic.json");
  await writeFile(
    response,
    JSON.stringify({
      verdict: "good_enough",
      camera_preset: null,
      findings: [],
    }),
  );
  assert.equal((await run("critic-save", "sample", response)).code, 0);
  await run("gallery", "sample");
  assert.match(await readFile(gallery.path, "utf8"), /Замечаний нет/);
});

test("bundle model frames are separate from photos and follow camera selection", async (t) => {
  const { dir, folder, bytes, init, read, run, step } = await setup(t);
  const bundle = await writeZip(join(dir, "bundle.zip"), [
    ["iso.png", bytes],
    [
      "visual.glb",
      Buffer.from("reference GLB fixture for the injected renderer"),
    ],
  ]);
  assert.equal(
    (await init("--bundle", bundle, "--route", "description")).code,
    0,
  );
  assert.equal((await step()).code, 0);
  const before = await run("critic-input", "sample");
  assert.deepEqual(
    before.references.map(({ file }) => file),
    ["front.png", "iso.png"],
  );
  assert.equal(before.model_reference.kind, "visual.glb");
  assert.deepEqual(Object.keys(before.model_reference.renders), [
    "ref",
    "n",
    "e",
    "s",
    "w",
  ]);
  assert.equal((await run("camera-sheet", "sample")).code, 0);
  assert.equal((await run("camera-select", "sample", "7")).code, 0);
  const after = await run("critic-input", "sample");
  assert.equal(after.model_reference.camera.preset, 7);
  assert.notEqual(
    after.model_reference.cameras.ref.alpha,
    before.model_reference.cameras.ref.alpha,
  );
  assert.deepEqual(
    after.model_reference.cameras.n,
    before.model_reference.cameras.n,
  );
  await writeFile(join(folder, "renders", "v1", "night.png"), bytes);
  const gallery = await run("gallery", "sample");
  assert.equal(gallery.code, 0);
  const html = await readFile(
    join(folder, "..", "..", "gallery", "index.html"),
    "utf8",
  );
  assert.match(html, /class="comparison triptych"/);
  assert.match(html, /class="facade-pair"/);
  assert.doesNotMatch(html, /night\.png/);

  const result = await read("result.json");
  await writeFile(
    join(folder, "result.json"),
    JSON.stringify({ ...result, route: "model" }),
  );
  await run("gallery", "sample");
  assert.match(
    await readFile(gallery.path, "utf8"),
    /После стилизации[\s\S]*Ночь · только свет окон[\s\S]*src="\.\.\/buildings\/sample\/renders\/v1\/night\.png"/,
  );
});

test("gallery shows versioned LOD images, measured budgets, and exceeded cells", async (t) => {
  const { folder, initialize, read, run, step } = await setup(t);
  await initialize();
  await step();
  const frame = await readFile(join(folder, "renders", "v1", "ref.png"));
  for (const image of ["lod1.png", "lod2.png", "far.png"]) {
    await writeFile(join(folder, "renders", "v1", image), frame);
  }
  const report = await read("validate", "v1.json");
  report.lod.lods[1].tris = report.lod.budgets[1].tris + 1;
  report.errors.push({
    code: "LOD1_TRIANGLE_BUDGET",
    path: "/lods/LOD1/tris",
    message: "Too many triangles",
  });
  const reportPath = join(folder, "validate", "v1.json");
  await writeFile(reportPath, JSON.stringify(report));
  const gallery = await run("gallery", "sample");
  const html = await readFile(gallery.path, "utf8");
  assert.match(
    html,
    /Уровни детализации[\s\S]*ref\.png[\s\S]*lod1\.png[\s\S]*lod2\.png[\s\S]*far\.png/,
  );
  assert.match(html, /LOD1 — 240 м слева, LOD2 — 640 м справа/);
  const { tris } = report.lod.lods[0];
  assert.ok(
    html.includes(`${tris} / ${report.lod.budgets[0].tris} — <strong>в норме`),
  );
  assert.ok(
    html.includes(
      `${report.lod.lods[1].tris} / ${report.lod.budgets[1].tris} — <strong>превышено`,
    ),
  );

  delete report.lod;
  await writeFile(reportPath, JSON.stringify(report));
  await run("gallery", "sample");
  assert.doesNotMatch(await readFile(gallery.path, "utf8"), /<caption>Бюджеты/);
});

test("reject records feedback and permits a new run after a good-enough verdict", async (t) => {
  const { folder, initialize, read, run, step } = await setup(t);
  await initialize();
  await step();
  const response = join(folder, "critic.json");
  await writeFile(
    response,
    JSON.stringify({
      verdict: "good_enough",
      camera_preset: null,
      findings: [],
    }),
  );
  await run("critic-save", "sample", response);
  assert.equal((await step()).errors[0].code, "ITERATION_GOOD_ENOUGH");
  assert.equal((await run("reject", "sample", "Нужен другой фасад")).code, 0);
  assert.equal((await read("result.json")).status, "rejected");
  assert.deepEqual(await read("rejection.json"), {
    version: 1,
    remark: "Нужен другой фасад",
  });
  assert.equal((await step()).result.status, "ready_for_review");
});

test("accept rebuilds human edits, registers the asset, and writes a diff only on approval", async (t) => {
  const { assets, examples, folder, initialize, read, run, step } =
    await setup(t);
  await initialize();
  const stepped = await step();
  assert.equal(stepped.result.validator.ok, true);
  assert.equal(
    stepped.result.skipped.some(({ step }) => step === "asset_validate"),
    false,
  );
  const before = await read("build", "v1", "asset.json");
  const edited = await read("desc_v1.json");
  edited.masses[0].floors = 4;
  edited.colors.brick_red = { sample: "brick" };
  const manifest = await read("input", "source.json");
  const { images } = manifest;
  await writeFile(
    join(folder, "evidence_v1.json"),
    JSON.stringify({
      schema: "building-evidence/1",
      images: { front: { path: "input/front.png", sha256: images[0].sha256 } },
      samples: {
        brick: { image: "front", px: [0, 0], radius: 0, rgb: [0, 0, 0] },
      },
    }),
  );
  await writeFile(join(folder, "desc_v1.json"), JSON.stringify(edited));
  const reference = join(folder, "input", "front.png");
  const original = await readFile(reference);
  await writeFile(reference, Buffer.concat([original, Buffer.from([1])]));
  assert.equal(
    (await run("accept", "sample")).errors[0].code,
    "REFERENCE_CHANGED",
  );
  await writeFile(reference, original);
  const accepted = await run("accept", "sample");
  assert.equal(
    accepted.code,
    0,
    JSON.stringify(accepted.errors ?? accepted.issues),
  );
  assert.equal((await read("result.json")).status, "accepted");
  const published = join(assets, "sample");
  assert.deepEqual(
    await readFile(join(published, "input", "front.png")),
    original,
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(published, "input", "source.json"), "utf8")),
    manifest,
  );
  assert.notEqual(
    JSON.parse(await readFile(join(published, "asset.json"), "utf8"))
      .description_hash,
    before.description_hash,
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(published, "description.json"), "utf8")),
    edited,
  );
  assert.equal(
    (await readFile(join(published, "build", "model.glb")))
      .subarray(0, 4)
      .toString(),
    "glTF",
  );
  const catalog = JSON.parse(
    await readFile(join(assets, "catalog.json"), "utf8"),
  );
  assert.equal(catalog.buildings[0].id, edited.id);
  assert.equal(
    accepted.result.validator.warnings.some(
      ({ code }) => code === "IMAGE_UNAVAILABLE",
    ),
    false,
  );
  const diff = await readFile(join(examples, "sample.md"), "utf8");
  assert.match(diff, /@@ "\/masses\/0\/floors" @@\s+- 5\s+\+ 4/);
  assert.equal(
    (await run("reject", "sample", "Too late")).errors[0].code,
    "REVIEW_STATE",
  );
});

test("records references, versions, skipped steps and proportion decisions", async (t) => {
  const { bytes, calls, folder, initialize, read, step } = await setup(
    t,
    [1.151, 1.15],
  );
  assert.equal((await initialize()).code, 0);
  const manifest = await read("input", "source.json");
  assert.deepEqual(manifest, {
    images: [
      {
        file: "front.png",
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    ],
    hints: {},
    bbox: {},
  });
  assert.deepEqual(await readFile(join(folder, "input", "front.png")), bytes);
  const invalidBox = await step("--bbox", '{"front.png":[1,1,100,100]}');
  assert.equal(invalidBox.code, 2);
  assert.deepEqual(calls, []);
  const first = await step("--bbox", '{"front.png":[0,0,100,100]}');
  assert.equal(first.code, 1);
  assert.equal(first.errors[0].code, "PROPORTION_MISMATCH");
  assert.equal(first.retry, true);
  const second = await step();
  assert.equal(second.code, 0);
  assert.equal(second.proportions.ok, true);
  assert.deepEqual(calls, [
    { description: "desc_v1.json", measure: true },
    { description: "desc_v2.json", measure: true },
  ]);
  const result = await read("result.json");
  assert.deepEqual(Object.keys(result).sort(), [
    "critic_last",
    "final_version",
    "iterations",
    "mode",
    "model_calls",
    "models",
    "route",
    "schema_gaps",
    "shape_gaps",
    "skipped",
    "status",
    "timings",
    "validator",
  ]);
  assert.deepEqual(result.models, { builder: null, critic: null });
  assert.equal(result.status, "ready_for_review");
  assert.equal(result.iterations, 2);
  assert.equal(result.final_version, 2);
  assert.equal(
    result.skipped.some(({ step }) => step === "critic"),
    false,
  );
  assert.equal(
    result.skipped.some(({ step }) => step === "proportions"),
    false,
  );
  for (const version of ["v1", "v2"]) {
    assert.deepEqual(await readdir(join(folder, "renders", version)), views);
  }
});

test("step bakes facades before building a baked mass override", async (t) => {
  const bakeCalls = [];
  const bakeFacades = async (bundle, masses, output) => {
    bakeCalls.push({ bundle, masses, output });
    const directory = join(output, "facades");
    await mkdir(directory, { recursive: true });
    const palette = PNG.sync.read(
      await readFile(new URL("../../assets/palette/core.png", import.meta.url)),
    );
    await writeFile(
      join(directory, "main_s.png"),
      encodeIndexedPng(
        32,
        52,
        new Uint8Array(32 * 52).fill(42),
        new Uint8Array(palette.data),
      ),
    );
    await writeFile(
      join(output, "facades.json"),
      JSON.stringify({
        schema: "baked-facades/1",
        facades: [
          {
            mass: "main",
            side: "s",
            file: "facades/main_s.png",
            width_px: 32,
            height_px: 52,
          },
        ],
      }),
    );
    return { ok: true, issues: [] };
  };
  const { calls, draft, folder, initialize, step } = await setup(
    t,
    [],
    { bakeFacades },
  );
  assert.equal((await initialize()).code, 0);
  const descriptionDraft = JSON.parse(await readFile(draft, "utf8"));
  descriptionDraft.details = [];
  descriptionDraft.masses[0].facades = { s: { source: "baked" } };
  await writeFile(draft, JSON.stringify(descriptionDraft));

  const bundle = join(folder, "input", "bundle");
  await mkdir(bundle, { recursive: true });
  await writeFile(join(bundle, "visual.glb"), "test visual");
  await writeFile(
    join(folder, "input", "bundle.json"),
    JSON.stringify({
      files: [{ file: "visual.glb", sha256: "test-hash" }],
    }),
  );
  await writeFile(
    join(folder, "shape.json"),
    JSON.stringify({
      bounds_px: [0, 0, 32, 32],
      masses: descriptionDraft.masses,
    }),
  );
  assert.deepEqual(
    await validateBuildingDescription(descriptionDraft, {
      assetDirectory: folder,
    }),
    { errors: [], warnings: [] },
  );

  const response = await step();
  assert.equal(bakeCalls.length, 1, JSON.stringify(response.errors));
  assert.equal(response.code, 0, JSON.stringify(response.errors));
  assert.deepEqual(bakeCalls, [
    {
      bundle,
      masses: join(folder, "shape.json"),
      output: join(folder, "input", "baked-facades"),
    },
  ]);
  assert.equal(calls.length, 1);
});

test("a shape sketch is checked before the build and can be replaced later", async (t) => {
  const { calls, draft, folder, init, read, run, step } = await setup(t);
  const sketch = join(dirname(draft), "sketch.obj");
  const box = (height) =>
    [
      ...[0, height].flatMap((y) =>
        [
          [0, 0],
          [10, 0],
          [10, -10],
          [0, -10],
        ].map(([x, z]) => `v ${x} ${y} ${z}`),
      ),
      "f 1 2 3 4",
      "f 5 6 7 8",
    ].join("\n");
  await writeFile(
    sketch,
    await readFile(
      fileURLToPath(new URL("./fixtures/shape-gable.obj", import.meta.url)),
    ),
  );
  assert.equal(
    (await init("--shape", sketch, "--shape-anchor", "corner")).errors[0].code,
    "INVALID_SHAPE",
  );
  const started = await init("--shape", sketch);
  assert.equal(started.code, 0);
  assert.deepEqual(
    started.shape.masses.map(({ id, rect_px, floors, roof }) => ({
      id,
      rect_px,
      floors,
      roof,
    })),
    [
      {
        id: "sketch_1",
        rect_px: [0, 0, 32, 32],
        floors: 3,
        roof: { type: "gable", ridge_axis: "x", pitch: "medium" },
      },
    ],
  );
  assert.equal((await read("result.json")).mode, "shape");
  assert.deepEqual((await read("result.json")).shape_gaps, []);
  assert.equal((await read("desc_v1.json")).masses[0].floors, 3);
  assert.deepEqual(Object.keys((await read("desc_v1.json")).facades), [
    "n",
    "e",
    "s",
    "w",
  ]);
  assert.equal(
    (await readFile(join(folder, "shape-top.png")))
      .subarray(0, 8)
      .toString("hex"),
    "89504e470d0a1a0a",
  );
  assert.equal((await read("input", "source.json")).shape.file, "shape.obj");
  assert.equal((await read("shape.json")).footprint_tiles.join(), "1,1");

  const fixture = JSON.parse(await readFile(draft, "utf8"));
  const generated = await read("desc_v1.json");
  fixture.footprint_tiles = generated.footprint_tiles;
  fixture.masses = generated.masses.map((mass) => ({
    ...mass,
    roof: { ...mass.roof, material: "roof_tile_red" },
  }));
  fixture.sockets = [];
  await writeFile(draft, JSON.stringify(fixture));
  fixture.masses[0].floors = 2;
  await writeFile(draft, JSON.stringify(fixture));
  const mismatch = await step();
  assert.equal(mismatch.retry, true);
  assert.deepEqual(
    mismatch.errors.map(({ code, path }) => `${code} ${path}`),
    ["SHAPE_LOCKED /masses/0/floors"],
  );
  assert.deepEqual(calls, []);
  fixture.masses[0].floors = 3;
  fixture.masses[0].roof = { type: "flat", material: "roof_tile_red" };
  await writeFile(draft, JSON.stringify(fixture));
  const roofMismatch = await step();
  assert.deepEqual(
    roofMismatch.errors.map(({ code, path }) => `${code} ${path}`),
    [
      "SHAPE_LOCKED /masses/0/roof/type",
      "SHAPE_LOCKED /masses/0/roof/ridge_axis",
      "SHAPE_LOCKED /masses/0/roof/pitch",
    ],
  );
  fixture.masses[0].roof = {
    type: "gable",
    ridge_axis: "x",
    pitch: "medium",
    material: "roof_tile_red",
  };
  await writeFile(draft, JSON.stringify(fixture));
  assert.equal((await step()).version, 1);
  assert.equal(calls.length, 1);

  await writeFile(sketch, box(40));
  assert.equal(
    (await run("reconstruct", "shape", "sample", "--shape", sketch)).code,
    0,
  );
  const taller = await step();
  assert.deepEqual(
    taller.errors.map(({ code, path }) => `${code} ${path}`),
    ["SHAPE_LOCKED /masses/0/floors", "SHAPE_LOCKED /masses/0/roof/type"],
  );
  assert.equal(calls.length, 1);
});

test("ignores source metadata and stops after two description retries", async (t) => {
  const { calls, draft, init, read, step } = await setup(t);
  assert.equal(
    (await init("--source", '{"type":"unknown","rights":"unknown"}')).code,
    0,
  );
  await writeFile(draft, "{");
  const first = await step();
  assert.equal(first.errors[0].code, "JSON_PARSE_ERROR");
  assert.equal(first.retry, true);
  await writeFile(draft, "{}");
  const second = await step();
  assert(second.errors.some(({ path }) => path === "/schema"));
  assert.equal(second.retry, true);
  const third = await step();
  assert.equal(third.retry, false);
  assert.equal((await step()).errors[0].code, "RETRY_LIMIT");
  assert.deepEqual(calls, []);
  assert.equal((await read("result.json")).final_version, null);
});

test("critic input is isolated and critic responses are schema-validated", async (t) => {
  const { folder, initialize, read, run, step } = await setup(t);
  assert.equal((await initialize()).code, 0);
  assert.equal((await step()).code, 0);

  const input = await run("critic-input", "sample");
  assert.equal(input.code, 0);
  assert.equal(input.critic_schema, "building-critic/1");
  assert.ok(input.fields.includes("masses"));
  assert.deepEqual(input.renders, {
    ref: "renders/v1/ref.png",
    n: "renders/v1/n.png",
    e: "renders/v1/e.png",
    s: "renders/v1/s.png",
    w: "renders/v1/w.png",
    top: "renders/v1/top.png",
  });
  const packageText = JSON.stringify(input);
  assert.doesNotMatch(
    packageText,
    /desc_v1\.json|log\.md|reasoning|builder|description/,
  );

  const invalid = join(folder, "invalid-critic.json");
  await writeFile(
    invalid,
    JSON.stringify({
      findings: [],
      camera_preset: null,
      verdict: "maybe",
    }),
  );
  const first = await run("critic-save", "sample", invalid);
  assert.equal(first.code, 1);
  assert.equal(first.retry, true);
  assert.equal(first.errors[0].code, "SCHEMA_VALIDATION_FAILED");
  const second = await run("critic-save", "sample", invalid);
  assert.equal(second.code, 1);
  assert.equal(second.retry, false);
  assert.equal((await read("result.json")).status, "stopped");

  const valid = join(folder, "valid-critic.json");
  await writeFile(
    valid,
    JSON.stringify({
      findings: [],
      camera_preset: 1,
      verdict: "good_enough",
    }),
  );
  await writeFile(
    join(folder, "critic", "v1.attempts.json"),
    JSON.stringify({ attempts: 0, retry: false }),
  );
  const saved = await run("critic-save", "sample", valid);
  assert.equal(saved.code, 0);
  assert.deepEqual(await read("critic", "v1.json"), {
    findings: [],
    camera_preset: 1,
    verdict: "good_enough",
  });
  const result = await read("result.json");
  assert.equal(result.status, "ready_for_review");
  assert.equal(result.critic_last.version, 1);
  assert.equal(result.critic_last.verdict, "good_enough");
});

test("shape mode excludes locked fields from critic input and reports model names", async (t) => {
  const { draft, folder, init, read, run, step } = await setup(t);
  const sketch = join(dirname(draft), "shape.obj");
  await writeFile(
    sketch,
    await readFile(
      fileURLToPath(new URL("./fixtures/shape-gable.obj", import.meta.url)),
    ),
  );
  assert.equal((await init("--shape", sketch)).code, 0);

  const scaffold = await read("desc_v1.json");
  const descriptionDraft = JSON.parse(await readFile(description, "utf8"));
  descriptionDraft.footprint_tiles = scaffold.footprint_tiles;
  descriptionDraft.masses = scaffold.masses.map((mass, index) => ({
    ...descriptionDraft.masses[index],
    ...mass,
    roof: { ...mass.roof, material: "roof_tile_red" },
  }));
  descriptionDraft.sockets = [];
  await writeFile(draft, JSON.stringify(descriptionDraft));
  const build = await step("--model", "builder-model");
  assert.equal(build.code, 0, JSON.stringify(build));
  assert.deepEqual(build.result.models, {
    builder: "builder-model",
    critic: null,
  });

  const input = await run("critic-input", "sample");
  assert.equal(input.mode, "shape");
  assert.equal(input.field_paths.includes("/masses/0/floors"), false);
  assert.equal(input.field_paths.includes("/masses/0/roof/type"), false);
  assert.equal(input.field_paths.includes("/masses/0/roof/material"), true);

  const lockedResponse = join(folder, "locked-critic.json");
  await writeFile(
    lockedResponse,
    JSON.stringify({
      findings: [
        {
          field: "masses[0].roof.type",
          observed: "flat",
          expected: "gable",
          severity: "high",
        },
      ],
      camera_preset: null,
      verdict: "continue",
    }),
  );
  const rejected = await run(
    "critic-save",
    "sample",
    lockedResponse,
    "--model",
    "critic-model",
  );
  assert.equal(rejected.code, 1);
  assert.equal(rejected.errors[0].code, "CRITIC_SHAPE_LOCKED");

  const validResponse = join(folder, "shape-critic.json");
  await writeFile(
    validResponse,
    JSON.stringify({
      findings: [],
      camera_preset: null,
      verdict: "good_enough",
    }),
  );
  const saved = await run(
    "critic-save",
    "sample",
    validResponse,
    "--model",
    "critic-model",
  );
  assert.equal(saved.code, 0);
  assert.deepEqual(saved.result.models, {
    builder: "builder-model",
    critic: "critic-model",
  });

  const gallery = await run("gallery");
  assert.match(
    await readFile(gallery.path, "utf8"),
    /Строитель: builder-model · Критик: critic-model/,
  );
  const evaluation = await run("eval");
  assert.deepEqual(evaluation.runs[0].models, saved.result.models);
});

test("a valid retry renders without bbox, but a high-impact gap waits for a decision", async (t) => {
  const { calls, draft, folder, initialize, read, run, step } = await setup(t);
  assert.equal((await initialize()).code, 0);
  await writeFile(draft, "{}");
  assert.equal((await step()).retry, true);
  await writeFile(draft, await readFile(description));
  const retry = await step();
  assert.equal(retry.code, 0);
  assert(retry.result.skipped.some(({ step }) => step === "proportions"));
  const gap = await run(
    "gap",
    "sample",
    "--field",
    "masses",
    "--observed",
    "A dome",
    "--workaround",
    "Flat roof",
    "--impact",
    "high",
  );
  assert.equal(gap.code, 0);
  assert.equal(gap.result.status, "waiting_decision");
  assert.equal((await step()).errors[0].code, "WAITING_DECISION");
  assert.deepEqual(calls, [{ description: "desc_v1.json", measure: false }]);
  const result = await read("result.json");
  assert.equal(result.status, "waiting_decision");
  assert.equal(result.final_version, 1);
  assert.equal(result.schema_gaps[0].impact, "high");
  assert.match(
    await readFile(join(folder, "log.md"), "utf8"),
    /description invalid.*retry allowed[\s\S]*Skipped v1 proportions[\s\S]*Schema gap \(high\)/,
  );
});

test("gap decisions either allow a workaround or resume after a linked task closes", async (t) => {
  const workaroundRun = await setup(t);
  assert.equal((await workaroundRun.initialize()).code, 0);
  assert.equal((await workaroundRun.step()).code, 0);
  const goodCritic = join(workaroundRun.folder, "good-critic.json");
  await writeFile(
    goodCritic,
    JSON.stringify({
      findings: [],
      camera_preset: null,
      verdict: "good_enough",
    }),
  );
  assert.equal(
    (await workaroundRun.run("critic-save", "sample", goodCritic)).code,
    0,
  );
  await workaroundRun.run(
    "gap",
    "sample",
    "--field",
    "facades.core",
    "--observed",
    "A continuous glazed core",
    "--workaround",
    "Use the nearest facade module",
    "--impact",
    "high",
  );
  const workaround = await workaroundRun.run(
    "gap-decide",
    "sample",
    "--field",
    "facades.core",
    "--workaround",
  );
  assert.equal(workaround.code, 0);
  assert.equal(workaround.result.status, "ready_for_review");
  assert.equal(workaround.result.schema_gaps[0].impact, "medium");
  assert.deepEqual(workaround.result.schema_gaps[0].decision, {
    kind: "workaround",
    decided_by: "human",
    version: 1,
  });
  assert.equal((await workaroundRun.step()).version, 2);

  const waitingRun = await setup(t);
  assert.equal((await waitingRun.initialize()).code, 0);
  assert.equal((await waitingRun.step()).code, 0);
  const gap = await waitingRun.run(
    "gap",
    "sample",
    "--field",
    "facades.core",
    "--observed",
    "A continuous glazed core",
    "--workaround",
    "Use the nearest facade module",
    "--impact",
    "high",
    "--task",
    "C-29",
  );
  assert.equal(gap.code, 0);
  assert.equal(gap.result.schema_gaps[0].task, "C-29");
  const decision = await waitingRun.run(
    "gap-decide",
    "sample",
    "--field",
    "facades.core",
    "--wait-for",
    "C-29",
  );
  assert.equal(decision.code, 0);
  assert.equal(decision.result.status, "waiting_schema");
  assert.equal((await waitingRun.step()).errors[0].code, "WAITING_SCHEMA");

  await writeFile(
    waitingRun.taskFile,
    '---\nid: "C-29"\nstatus: "done"\n---\n\n# C-29\n',
  );
  const resumed = await waitingRun.step();
  assert.equal(resumed.code, 0);
  assert.equal(resumed.version, 2);
  assert.equal(resumed.result.status, "ready_for_review");
  assert.equal(resumed.result.schema_gaps[0].resolved, true);
  const resultPath = join(waitingRun.folder, "result.json");
  const pending = await waitingRun.read("result.json");
  pending.schema_gaps[0].resolved = false;
  await writeFile(resultPath, JSON.stringify(pending));
  assert.equal((await waitingRun.run("accept", "sample")).errors[0].code, "REVIEW_STATE");
  pending.schema_gaps[0].resolved = true;
  await writeFile(resultPath, JSON.stringify(pending));
  const accepted = await waitingRun.run("accept", "sample");
  assert.equal(accepted.code, 0, JSON.stringify(accepted.errors ?? accepted.issues));
});

test("camera sheet selection is saved, rerenders ref and persists for later versions", async (t) => {
  const { bytes, calls, cameraCalls, folder, initialize, read, run, step } =
    await setup(t, [1, 1]);
  assert.equal((await initialize()).code, 0);
  assert.equal((await step("--bbox", '{"front.png":[0,0,100,100]}')).code, 0);

  const sheet = await run("camera-sheet", "sample");
  assert.equal(sheet.code, 0);
  assert.equal(sheet.version, 1);
  assert.deepEqual(
    sheet.presets.map(({ number }) => number),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.deepEqual(
    await readFile(join(folder, "renders", "v1", "camera-sheet.png")),
    bytes,
  );

  const selection = await run("camera-select", "sample", "3");
  assert.equal(selection.code, 0);
  assert.deepEqual(selection.camera, {
    schema: "building-camera/1",
    preset: 3,
    name: "SE 30°",
    alpha_degrees: -45,
    tilt_degrees: 30,
  });
  assert.deepEqual(
    await read("renders", "v1", "camera.json"),
    selection.camera,
  );
  assert.deepEqual(cameraCalls, [{ preset: 3, measure: true }]);
  assert.equal((await read("validate", "v1.json")).proportions.actual, 1);
  assert.equal(
    (await read("result.json")).skipped.some(
      ({ step: skippedStep }) => skippedStep === "match_camera",
    ),
    false,
  );

  assert.equal((await step()).code, 0);
  assert.deepEqual(calls.at(-1), {
    description: "desc_v2.json",
    measure: true,
    camera: 3,
  });
  assert.deepEqual(
    await read("renders", "v2", "camera.json"),
    selection.camera,
  );
});

test("camera selection requires a rendered sheet and a known preset", async (t) => {
  const { initialize, run, step } = await setup(t);
  assert.equal((await initialize()).code, 0);
  assert.equal((await step()).code, 0);
  assert.equal(
    (await run("camera-select", "sample", "9")).errors[0].code,
    "ARGUMENT_ERROR",
  );
  assert.equal(
    (await run("camera-select", "sample", "1")).errors[0].code,
    "CAMERA_SHEET_REQUIRED",
  );
});
