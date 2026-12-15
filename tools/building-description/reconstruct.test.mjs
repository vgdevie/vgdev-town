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
import { basename, join } from "node:path";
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
  const render = async (desc, renders, asset, measure) => {
    calls.push({ description: basename(desc), measure });
    await mkdir(renders, { recursive: true });
    await mkdir(asset, { recursive: true });
    for (const view of views) await writeFile(join(renders, view), bytes);
    return { buildMs: 1, renderMs: 2, silhouetteAspect: aspects.shift() };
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
      { workspace, render },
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
  return { bytes, calls, draft, folder, init, initialize, read, run, step };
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
    result.skipped.find(({ step }) => step === "critic").reason,
    "C-22",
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
