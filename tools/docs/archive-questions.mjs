import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const sourcePath = path.join(
  root,
  "docs/specs/50-quality/52-open-questions.md",
);
const archivePath = path.join(
  root,
  "docs/specs/50-quality/52-open-questions-archive.md",
);
const source = fs.readFileSync(sourcePath, "utf8");
const lines = source.split(/\r?\n/);
const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
const moved = [];
const retained = [];

for (const line of lines) {
  const status = line.trimEnd().split("|").at(-2)?.trim() ?? "";
  const resolved = /^\*\*(?:решено|закрыто)(?=\s|:|\*)/iu.test(status);
  const resolvedDate = status.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1];
  if (
    resolved &&
    resolvedDate &&
    Date.parse(`${resolvedDate}T00:00:00Z`) < cutoff &&
    line.startsWith("|")
  ) {
    moved.push(line);
  } else {
    retained.push(line);
  }
}

if (!moved.length) process.exit(0);
const archiveHeader = [
  "# Архив закрытых вопросов",
  "",
  "Закрытые вопросы, перенесённые из `52-open-questions.md` по достижении 14 дней.",
  "",
  ...lines.filter((line) => line.startsWith("|")).slice(0, 2),
];
const existing = fs.existsSync(archivePath)
  ? fs.readFileSync(archivePath, "utf8").trimEnd().split(/\r?\n/)
  : archiveHeader;
const existingRows = new Set(existing.filter((line) => line.startsWith("|")));
const uniqueMoved = moved.filter((line) => !existingRows.has(line));
if (uniqueMoved.length) {
  fs.writeFileSync(
    archivePath,
    `${[...existing, ...uniqueMoved].join("\n")}\n`,
  );
}
fs.writeFileSync(sourcePath, `${retained.join("\n")}`);
console.log(`Archived ${uniqueMoved.length} closed question(s).`);
