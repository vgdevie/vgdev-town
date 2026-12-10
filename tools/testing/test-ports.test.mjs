import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { testPort } from "./test-ports.mjs";

test("worktree test ports use a stable adjacent range and support an override", (t) => {
  const previous = process.env.VGDEV_TEST_PORT_BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.VGDEV_TEST_PORT_BASE;
    else process.env.VGDEV_TEST_PORT_BASE = previous;
  });

  delete process.env.VGDEV_TEST_PORT_BASE;
  const base = testPort();
  assert.equal(testPort(), base);
  assert.equal(testPort(1), base + 1);
  assert.equal(testPort(2), base + 2);

  process.env.VGDEV_TEST_PORT_BASE = "65535";
  assert.equal(testPort(), 65535);
  assert.throws(() => testPort(1), /Invalid test port/);
});

test("separate worktree directories receive different test ports", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vgdev-test-ports-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.VGDEV_TEST_PORT_BASE;
  const moduleUrl = new URL("./test-ports.mjs", import.meta.url).href;
  const portFor = (directory) =>
    Number(
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { testPort } from ${JSON.stringify(moduleUrl)}; console.log(testPort());`,
        ],
        { cwd: directory, env, encoding: "utf8" },
      ).trim(),
    );
  const firstDirectory = path.join(root, "first");
  fs.mkdirSync(firstDirectory);
  const firstPort = portFor(firstDirectory);

  let differentPort;
  for (let index = 0; index < 20; index++) {
    const directory = path.join(root, `second-${index}`);
    fs.mkdirSync(directory);
    const port = portFor(directory);
    if (port !== firstPort) {
      differentPort = port;
      break;
    }
  }
  assert.notEqual(differentPort, undefined);
});
