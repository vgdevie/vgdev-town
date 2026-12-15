import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { writeBoards } from "./board.mjs";
import { checkTasks } from "./check.mjs";
import { serializeFrontMatter } from "./metadata.mjs";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vgdev-tasks-"));
  fs.mkdirSync(path.join(root, "docs", "tasks", "A-engine"), {
    recursive: true,
  });
  fs.mkdirSync(path.join(root, "docs", "decisions"), { recursive: true });
  fs.mkdirSync(path.join(root, "docs", "specs"), { recursive: true });
  fs.writeFileSync(path.join(root, "docs", "tasks", "BOARD-sections.md"), "");
  const makeTask = (id, deps = []) => ({
    id,
    title: `Fixture ${id}`,
    status: "todo",
    stream: "A",
    owner: "agent",
    deps,
    complexity: "standard",
    complexity_reason: "fixture",
    milestone: "M0",
    tags: [],
    accepted: null,
    closed_at: null,
  });
  for (const [id, deps] of [
    ["M0-01", []],
    ["M0-02", []],
  ]) {
    const metadata = makeTask(id, deps);
    fs.writeFileSync(
      path.join(root, "docs", "tasks", "A-engine", `${id}.md`),
      serializeFrontMatter(metadata, `# ${id} Fixture\n\n## Итог\n\nfixture\n`),
    );
  }
  writeBoards(root, new Date("2026-12-08T00:00:00Z"));
  return { root, makeTask };
}

test("task check catches broken dependencies and cycles", (t) => {
  const { root } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const firstPath = path.join(root, "docs", "tasks", "A-engine", "M0-01.md");
  const secondPath = path.join(root, "docs", "tasks", "A-engine", "M0-02.md");
  let first = fs.readFileSync(firstPath, "utf8");
  fs.writeFileSync(firstPath, first.replace("deps: []", 'deps: ["M0-99"]'));
  writeBoards(root, new Date("2026-12-08T00:00:00Z"));
  assert.ok(
    checkTasks(root, new Date("2026-12-08T00:00:00Z")).some((error) =>
      error.includes("broken dependency"),
    ),
  );

  first = fs
    .readFileSync(firstPath, "utf8")
    .replace('deps: ["M0-99"]', 'deps: ["M0-02"]');
  fs.writeFileSync(firstPath, first);
  fs.writeFileSync(
    secondPath,
    fs.readFileSync(secondPath, "utf8").replace("deps: []", 'deps: ["M0-01"]'),
  );
  writeBoards(root, new Date("2026-12-08T00:00:00Z"));
  assert.ok(
    checkTasks(root, new Date("2026-12-08T00:00:00Z")).some((error) =>
      error.includes("dependency cycle"),
    ),
  );
});

test("task check accepts boards that are only behind on age-based archiving", (t) => {
  const { root } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "docs", "tasks", "A-engine", "M0-01.md");
  fs.writeFileSync(
    file,
    fs
      .readFileSync(file, "utf8")
      .replace('status: "todo"', 'status: "done"')
      .replace("closed_at: null", 'closed_at: "2026-12-01"'),
  );
  writeBoards(root, new Date("2026-12-08T00:00:00Z"));
  const later = new Date("2026-12-20T00:00:00Z");
  assert.deepEqual(checkTasks(root, later), []);

  fs.writeFileSync(
    file,
    fs.readFileSync(file, "utf8").replace("Fixture M0-01", "Renamed M0-01"),
  );
  assert.ok(
    checkTasks(root, later).some((error) => error.includes("BOARD.md is stale")),
  );
});

test("task check catches stale boards, invalid metadata, and review without an outcome", (t) => {
  const { root } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "docs", "tasks", "A-engine", "M0-01.md");
  let source = fs.readFileSync(file, "utf8");
  fs.writeFileSync(
    file,
    source
      .replace('status: "todo"', 'status: "review"')
      .replace("## Итог\n\nfixture", "## Итог\n\n"),
  );
  writeBoards(root, new Date("2026-12-08T00:00:00Z"));
  const errors = checkTasks(root, new Date("2026-12-08T00:00:00Z"));
  assert.ok(errors.some((error) => error.includes('empty "Итог"')));

  fs.writeFileSync(path.join(root, "docs", "tasks", "BOARD.md"), "stale\n");
  assert.ok(
    checkTasks(root, new Date("2026-12-08T00:00:00Z")).some((error) =>
      error.includes("BOARD.md is stale"),
    ),
  );

  source = fs
    .readFileSync(file, "utf8")
    .replace('status: "review"', 'status: "unknown"');
  fs.writeFileSync(file, source);
  assert.ok(
    checkTasks(root, new Date("2026-12-08T00:00:00Z")).some((error) =>
      error.includes('unknown status "unknown"'),
    ),
  );

  fs.writeFileSync(file, source.replace("deps: []", "deps: 1"));
  assert.ok(
    checkTasks(root, new Date("2026-12-08T00:00:00Z")).some((error) =>
      error.includes("deps must be an array"),
    ),
  );
});

test("task check catches duplicate ADR numbers", (t) => {
  const { root } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(root, "docs", "decisions", "0001-one.md"),
    "# one\n",
  );
  fs.writeFileSync(
    path.join(root, "docs", "decisions", "0001-two.md"),
    "# two\n",
  );
  assert.ok(
    checkTasks(root, new Date("2026-12-08T00:00:00Z")).some((error) =>
      error.includes("duplicate ADR number 0001"),
    ),
  );
});

test("task check rejects specification history paragraphs and inline amendments", (t) => {
  const { root } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "docs", "specs", "00-project");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "04-workflow.md");
  fs.writeFileSync(
    file,
    "# Текущее правило\n- **Изменено 2026-12-07:** правило.\n## Правки 2026-12-08\n## Что изменилось: история\n- Поле (изменено 2026-12-08).\n- «Изменено …» не добавляется.\n",
  );
  const issues = checkTasks(root, new Date("2026-12-08T00:00:00Z"));
  assert.deepEqual(issues.map((issue) => issue.split("04-workflow.md:")[1]?.[0]), ["2", "3", "4", "5"]);
});
