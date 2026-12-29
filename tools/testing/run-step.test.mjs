import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

function runQuiet(script) {
  const moduleUrl = new URL("./run-step.mjs", import.meta.url).href;
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { createRunner } from ${JSON.stringify(moduleUrl)};
       createRunner({ quiet: true })("step", process.execPath, ["-e", ${JSON.stringify(script)}]);`,
    ],
    { encoding: "utf8" },
  );
}

test("quiet mode hides successful output", () => {
  const result = runQuiet("console.log('noise'); console.error('noise')");
  assert.equal(result.status, 0);
  assert.equal(result.stdout + result.stderr, "");
});

test("quiet mode prints failures and keeps the exit code", () => {
  const result = runQuiet(
    "console.log('out detail'); console.error('err detail'); process.exit(3)",
  );
  assert.equal(result.status, 3);
  assert.match(result.stdout, /out detail/);
  assert.match(result.stderr, /err detail[\s\S]*step failed with exit code 3/);
});
