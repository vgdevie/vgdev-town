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
import test from "node:test";
import { PNG } from "pngjs";
import { runReconstructionCli } from "./reconstruct.mjs";

const description = new URL("./fixtures/valid.json", import.meta.url);
const source = JSON.parse(await readFile(description, "utf8")).source;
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
  const calls = [];
  const cameraCalls = [];
  const render = async (desc, renders, asset, measure, camera) => {
    calls.push({
      description: basename(desc),
      measure,
      ...(camera && { camera: camera.number }),
    });
    await mkdir(renders, { recursive: true });
    await mkdir(asset, { recursive: true });
    for (const view of views) await writeFile(join(renders, view), bytes);
    return { buildMs: 1, renderMs: 2, silhouetteAspect: aspects.shift() };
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
      { workspace, render, renderSheet, renderPreset },
    );
    return { code, ...JSON.parse(stdout) };
  }
  const init = (...args) =>
    run("reconstruct", "init", "sample", "--image", reference, ...args);
  const initialize = () => init("--source", JSON.stringify(source));
  const step = (...args) =>
    run("reconstruct", "step", "sample", "--desc", draft, ...args);
  const read = async (...path) =>
    JSON.parse(await readFile(join(folder, ...path), "utf8"));
  return {
    bytes,
    calls,
    cameraCalls,
    draft,
    folder,
    init,
    initialize,
    read,
    run,
    step,
  };
}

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
    source,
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
    "model_calls",
    "schema_gaps",
    "skipped",
    "status",
    "timings",
    "validator",
  ]);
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
    assert.deepEqual((await read(`desc_${version}.json`)).source, source);
  }
});

test("rejects missing rights, keeps structured validation errors and stops after two retries", async (t) => {
  const { calls, draft, init, initialize, read, step } = await setup(t);
  assert.notEqual((await init()).code, 0);
  assert.equal(
    (await init("--source", '{"type":"own_drawing","rights":"public_domain"}'))
      .errors[0].code,
    "INVALID_SOURCE",
  );
  assert.equal((await initialize()).code, 0);
  await writeFile(draft, "{");
  const first = await step();
  assert.equal(first.errors[0].code, "JSON_PARSE_ERROR");
  assert.equal(first.retry, true);
  await writeFile(draft, "{}");
  const second = await step();
  assert(second.errors.some(({ path }) => path === "/source"));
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
  assert.doesNotMatch(packageText, /desc_v1\.json|log\.md|reasoning|builder|description/);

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
  await writeFile(join(folder, "critic", "v1.attempts.json"), JSON.stringify({ attempts: 0, retry: false }));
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

test("a valid retry renders without bbox, but a high-impact gap stops further steps", async (t) => {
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
  assert.equal((await step()).errors[0].code, "SCHEMA_GAP");
  assert.deepEqual(calls, [{ description: "desc_v1.json", measure: false }]);
  const result = await read("result.json");
  assert.equal(result.status, "stopped");
  assert.equal(result.final_version, 1);
  assert.equal(result.schema_gaps[0].impact, "high");
  assert.match(
    await readFile(join(folder, "log.md"), "utf8"),
    /description invalid.*retry allowed[\s\S]*Skipped v1 proportions[\s\S]*Schema gap \(high\)/,
  );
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
