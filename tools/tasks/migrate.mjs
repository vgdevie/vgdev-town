import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseFrontMatter,
  readLegacyTask,
  serializeFrontMatter,
  taskFiles,
} from "./metadata.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const snapshotPath = path.join(
  root,
  "tools",
  "tasks",
  "migration-snapshot.json",
);
const writeSnapshot = process.argv.includes("--snapshot");
const files = taskFiles(root);
const snapshot = [];

for (const file of files) {
  const source = fs.readFileSync(file, "utf8");
  if (/^---\r?\n/.test(source)) continue;
  const { metadata, body } = readLegacyTask(source, file, root);
  const migrated = serializeFrontMatter(metadata, body);
  assert.deepEqual(parseFrontMatter(migrated, file).metadata, metadata, file);
  snapshot.push(
    Object.fromEntries(
      ["id", "status", "owner", "deps", "complexity", "complexity_reason"].map(
        (key) => [key, metadata[key]],
      ),
    ),
  );
  fs.writeFileSync(file, migrated);
}

if (writeSnapshot && snapshot.length) {
  fs.writeFileSync(
    snapshotPath,
    `${JSON.stringify(
      snapshot.sort((a, b) => a.id.localeCompare(b.id)),
      null,
      2,
    )}\n`,
  );
}
console.log(`Migrated ${snapshot.length} task files.`);
