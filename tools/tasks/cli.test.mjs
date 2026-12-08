import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { writeBoards } from "./board.mjs";
import { runTaskCommand } from "./cli.mjs";
import { loadTasks, serializeFrontMatter } from "./metadata.mjs";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vgdev-task-cli-"));
  const taskRoot = path.join(root, "docs", "tasks");
  fs.mkdirSync(path.join(taskRoot, "A-engine"), { recursive: true });
  fs.mkdirSync(path.join(taskRoot, "B-maps"), { recursive: true });
  fs.mkdirSync(path.join(taskRoot, "T-tooling"), { recursive: true });
  fs.mkdirSync(path.join(root, "docs", "decisions"), { recursive: true });
  fs.mkdirSync(path.join(root, "docs", "specs"), { recursive: true });
  fs.writeFileSync(path.join(taskRoot, "BOARD-sections.md"), "");
  fs.copyFileSync(
    path.join(import.meta.dirname, "..", "..", "docs", "tasks", "_template.md"),
    path.join(taskRoot, "_template.md"),
  );
  const body = (result = "Implementation works.") =>
    `# Test task\n\n## Проверить человеку\n\n- Inspect the result.\n\n## Итог\n\n${result}\n`;
  const add = (id, status, result) => {
    const stream = id.startsWith("M") ? "A" : id.split("-")[0];
    const metadata = {
      id,
      title: `Title ${id}`,
      status,
      stream,
      owner: "agent",
      deps: [],
      complexity: "standard",
      complexity_reason: "fixture",
      milestone: id.startsWith("M")
        ? id.match(/^M\d+/)[0]
        : id.startsWith("B-")
          ? "M2"
          : "T",
      tags: id === "M0-01" ? ["roads", "ui", "pwa"] : [],
      accepted: null,
      closed_at: null,
    };
    const directory = id.startsWith("M")
      ? "A-engine"
      : id.startsWith("B-")
        ? "B-maps"
        : "T-tooling";
    fs.writeFileSync(
      path.join(taskRoot, directory, `${id}.md`),
      serializeFrontMatter(metadata, body(result)),
    );
  };
  add("M0-01", "todo");
  add("M0-02", "in-progress", "");
  add("M0-03", "review");
  add("B-01", "todo");
  writeBoards(root);
  return { root, taskRoot };
}

function metadata(root, id) {
  return loadTasks(root).find((task) => task.metadata.id === id).metadata;
}

test("task CLI enforces review requirements and supports start, review, done, and accept", async (t) => {
  const { root, taskRoot } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const log = console.log;
  console.log = () => {};
  t.after(() => {
    console.log = log;
  });

  await runTaskCommand(["start", "M0-01"], root);
  assert.equal(metadata(root, "M0-01").status, "in-progress");
  await assert.rejects(
    runTaskCommand(["review", "M0-02"], root),
    /fill "## Итог"/,
  );

  const secondPath = path.join(taskRoot, "A-engine", "M0-02.md");
  const second = fs
    .readFileSync(secondPath, "utf8")
    .replace("## Итог\n\n\n", "## Итог\n\nImplemented the behavior.\n");
  fs.writeFileSync(secondPath, second);
  await runTaskCommand(["review", "M0-02"], root);
  assert.equal(metadata(root, "M0-02").status, "review");
  await runTaskCommand(["done", "M0-02"], root);
  assert.equal(metadata(root, "M0-02").status, "done");
  assert.ok(metadata(root, "M0-02").closed_at);
  const currentMonth = new Date().toISOString().slice(0, 7);
  assert.match(
    fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"),
    new RegExp(
      `\\[${currentMonth}\\]\\(docs/changelog/${currentMonth}\\.md\\)`,
    ),
  );

  await runTaskCommand(["accept", "M0-03"], root);
  assert.equal(metadata(root, "M0-03").status, "done");
  assert.ok(metadata(root, "M0-03").accepted);
  assert.ok(fs.existsSync(path.join(root, "docs", "changelog")));
});

test("reject returns a task to todo with dated notes; new chooses collision-free IDs", async (t) => {
  const { root, taskRoot } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const log = console.log;
  console.log = () => {};
  t.after(() => {
    console.log = log;
  });

  await runTaskCommand(["reject", "M0-03", "Need another screenshot."], root);
  assert.equal(metadata(root, "M0-03").status, "todo");
  const rejected = fs.readFileSync(
    path.join(taskRoot, "A-engine", "M0-03.md"),
    "utf8",
  );
  assert.match(
    rejected,
    /## Замечания приёмки\n\n- \d{4}-\d{2}-\d{2}: Need another screenshot\./,
  );

  await runTaskCommand(["new", "B", "New map test"], root);
  await runTaskCommand(["new", "B", "Another map test"], root);
  assert.ok(fs.existsSync(path.join(taskRoot, "B-maps", "B-02.md")));
  assert.ok(fs.existsSync(path.join(taskRoot, "B-maps", "B-03.md")));
});

test("show --json returns focused checks for the task's areas", async (t) => {
  const { root } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const output = [];
  t.mock.method(console, "log", (line) => output.push(line));
  await runTaskCommand(["show", "M0-01", "--json"], root);
  const result = JSON.parse(output.join("\n"));
  assert.deepEqual(result.checks, [
    "pnpm check:fast",
    "pnpm test:road-goldens",
    'pnpm test:visual --grep "@roads|@ui|@pwa"',
    'pnpm test:pwa --grep "@pwa"',
  ]);
});
