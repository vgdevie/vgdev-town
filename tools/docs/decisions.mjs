import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const decisionsPath = path.join(root, "docs/decisions");
const decisions = fs
  .readdirSync(decisionsPath)
  .filter((name) => /^\d{4}-.+\.md$/.test(name))
  .map((name) => {
    const contents = fs.readFileSync(path.join(decisionsPath, name), "utf8");
    const number = name.slice(0, 4);
    const title = contents.match(/^#\s+\d{4}\.?\s+(.+)$/m)?.[1] ?? name;
    return { number, title, name };
  })
  .sort((left, right) => left.number.localeCompare(right.number));

const lines = [
  "# Решения (ADR)",
  "Одно решение = один файл `NNNN-название.md`: контекст, решение, последствия, дата.",
  "Принятое решение не пересматривается без отдельной задачи.",
  "",
  "| № | Решение |",
  "|---|---|",
  ...decisions.map(
    ({ number, title, name }) => `| [${number}](${name}) | ${title} |`,
  ),
  "",
];
const output = lines.join("\n");
const indexPath = path.join(decisionsPath, "README.md");
if (
  !fs.existsSync(indexPath) ||
  fs.readFileSync(indexPath, "utf8") !== output
) {
  fs.writeFileSync(indexPath, output);
}
