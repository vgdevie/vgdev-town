import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  loadTasks,
  parseFrontMatter,
  readLegacyTask,
  serializeFrontMatter,
} from "./metadata.mjs";

const root = path.resolve(import.meta.dirname, "../..");

test("the historical migration snapshot accounts for every migrated task", () => {
  const snapshot = JSON.parse(
    fs.readFileSync(
      path.join(root, "tools", "tasks", "migration-snapshot.json"),
      "utf8",
    ),
  );
  const currentIds = new Set(loadTasks(root).map(({ metadata }) => metadata.id));
  for (const expected of snapshot) {
    assert.ok(currentIds.has(expected.id), `missing migrated task ${expected.id}`);
  }
});

test("legacy status, executor, dependencies, complexity, and outcome survive migration", () => {
  const source = `# M4-99 Fixture\n\n| Поле | Значение |\n|---|---|\n| Статус | review |\n| Поток | A. Движок и мир |\n| Исполнитель | agent+human |\n| Зависит от | M4-01, M4-02 |\n| Сложность | heavy — edge geometry |\n\n## Итог\n\nDone.\n`;
  const parsed = readLegacyTask(source, "M4-99.md", root);
  assert.equal(parsed.metadata.status, "review");
  assert.equal(parsed.metadata.owner, "agent+human");
  assert.deepEqual(parsed.metadata.deps, ["M4-01", "M4-02"]);
  assert.equal(parsed.metadata.complexity, "heavy");
  assert.equal(parsed.metadata.complexity_reason, "edge geometry");
  const roundTrip = parseFrontMatter(
    serializeFrontMatter(parsed.metadata, parsed.body),
  );
  assert.deepEqual(roundTrip.metadata, parsed.metadata);
  assert.equal(roundTrip.body.trim(), "# M4-99 Fixture\n\n## Итог\n\nDone.");
});
