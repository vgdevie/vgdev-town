import assert from "node:assert/strict";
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
import { PNG } from "pngjs";
import { runReconstructionCli } from "./reconstruct.mjs";
import { runCli as runBuildingCli } from "./cli.mjs";

const description = new URL("./fixtures/valid.json", import.meta.url);
const views = ["e.png", "n.png", "ref.png", "s.png", "top.png", "w.png"];

async function setup(t, aspects = []) {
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
  await writeFile(
    taskFile,
    '---\nid: "C-29"\nstatus: "todo"\n---\n\n# C-29\n',
  );
  const assets = join(dir, "assets", "buildings");
  const examples = join(dir, "examples");
  const calls = [];
  const cameraCalls = [];
  const render = async (desc, renders, asset, measure, camera) => {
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
    };
  };
  const renderSheet = async (_desc, output, presets) => {
    assert.equal(presets.length, 8);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, bytes);
  };
  const renderPreset = async (_desc, output, preset, _asset, measure) => {
    cameraCalls.push({ preset: preset.number, measure });
    await writeFile(output, bytes);
    return {
      buildMs: 3,
      renderMs: 4,
      silhouetteAspect: 1,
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
    [
      "SHAPE_LOCKED /masses/0/floors",
      "SHAPE_LOCKED /masses/0/roof/type",
    ],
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
