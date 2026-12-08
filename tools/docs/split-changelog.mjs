import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const changelogPath = path.join(root, "CHANGELOG.md");
const source = fs.readFileSync(changelogPath, "utf8");
const blocks = source.trim().split(/\r?\n\s*\r?\n/);
const entries = blocks.filter((block) =>
  /^-\s+\d{4}-\d{2}-\d{2}\b/.test(block),
);
if (!entries.length || entries.length !== blocks.length - 2) {
  throw new Error(
    "Changelog contains an unexpected block; no files were changed.",
  );
}

const byMonth = new Map();
for (const entry of entries) {
  const month = entry.match(/^-\s+(\d{4}-\d{2})-/)[1];
  const monthEntries = byMonth.get(month) ?? [];
  monthEntries.push(entry);
  byMonth.set(month, monthEntries);
}

const changelogDirectory = path.join(root, "docs/changelog");
fs.mkdirSync(changelogDirectory, { recursive: true });
for (const [month, monthEntries] of byMonth) {
  const file = path.join(changelogDirectory, `${month}.md`);
  const existing = fs.existsSync(file)
    ? fs
        .readFileSync(file, "utf8")
        .split(/\r?\n\s*\r?\n/)
        .slice(1)
    : [];
  const unique = [...existing, ...monthEntries].filter(
    (entry, index, list) => list.indexOf(entry) === index,
  );
  fs.writeFileSync(file, `# ${month}\n\n${unique.join("\n\n")}\n`);
}

const index = [
  "# Changelog",
  "",
  "История изменений сгруппирована по месяцам.",
  "",
  ...[...byMonth.keys()]
    .sort()
    .reverse()
    .map((month) => `- [${month}](docs/changelog/${month}.md)`),
  "",
];
fs.writeFileSync(changelogPath, index.join("\n"));
