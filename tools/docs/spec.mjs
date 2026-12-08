import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const [command, ...terms] = process.argv.slice(2);
const query = terms.join(" ").trim();
if (command !== "where" || !query) {
  console.error("Usage: pnpm spec where <word>");
  process.exit(1);
}

function markdownFiles(directory) {
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) return markdownFiles(file);
      return entry.name.endsWith(".md") ? [file] : [];
    })
    .sort();
}

function sourceFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(file);
      return /\.(?:ts|tsx|rs)$/.test(entry.name) ? [file] : [];
    })
    .sort();
}

function relative(file) {
  return path.relative(root, file).split(path.sep).join("/");
}

const needle = query.toLocaleLowerCase();
const matches = [];
for (const file of markdownFiles(path.join(root, "docs/specs"))) {
  const contents = fs.readFileSync(file, "utf8");
  let currentHeading = path.basename(file, ".md");
  const matchingSections = new Map();
  for (const [index, line] of contents.split(/\r?\n/).entries()) {
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) currentHeading = heading[2];
    if (
      line.toLocaleLowerCase().includes(needle) &&
      !matchingSections.has(currentHeading)
    ) {
      matchingSections.set(currentHeading, index + 1);
    }
  }
  for (const [section, line] of matchingSections) {
    matches.push(`${relative(file)}:${line} — ${section}`);
  }
}

const sourceRoots = ["apps/game/src", "packages"];
for (const directory of sourceRoots) {
  const absolute = path.join(root, directory);
  if (!fs.existsSync(absolute)) continue;
  for (const file of sourceFiles(absolute)) {
    const contents = fs.readFileSync(file, "utf8");
    for (const [index, line] of contents.split(/\r?\n/).entries()) {
      const anchor = line.match(/^\s*\/\/\s*spec:\s*(\S+?)(?:#(.+))?\s*$/);
      if (!anchor) continue;
      const label = [anchor[1], anchor[2]].filter(Boolean).join("#");
      if (label.toLocaleLowerCase().includes(needle)) {
        matches.push(`${relative(file)}:${index + 1} — spec: ${label}`);
      }
    }
  }
}

if (!matches.length) {
  console.error(`No specification headings or code anchors match "${query}".`);
  process.exit(1);
}
console.log(matches.join("\n"));
