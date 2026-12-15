import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { archiveCutoffDates, generateBoards } from "./board.mjs";
import { loadTasks, TASK_FIELDS, TASK_STATUSES } from "./metadata.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

export function checkTasks(rootPath = root, now = new Date()) {
  const tasks = loadTasks(rootPath);
  const errors = [];
  const byId = new Map();
  const allowedStreams = new Set(["A", "B", "C", "E", "T"]);
  const allowedOwners = new Set(["agent", "human", "agent+human"]);
  const allowedComplexities = new Set(["heavy", "standard"]);
  for (const task of tasks) {
    const { metadata, body, file } = task;
    for (const field of Object.keys(metadata)) {
      if (!TASK_FIELDS.includes(field))
        errors.push(`${file}: unknown field "${field}"`);
    }
    for (const field of TASK_FIELDS) {
      if (!(field in metadata))
        errors.push(`${file}: missing field "${field}"`);
    }
    if (byId.has(metadata.id))
      errors.push(`${file}: duplicate task ID "${metadata.id}"`);
    byId.set(metadata.id, task);
    if (!TASK_STATUSES.includes(metadata.status)) {
      errors.push(`${file}: unknown status "${metadata.status}"`);
    }
    if (!allowedStreams.has(metadata.stream))
      errors.push(`${file}: unknown stream "${metadata.stream}"`);
    if (!allowedOwners.has(metadata.owner))
      errors.push(`${file}: unknown owner "${metadata.owner}"`);
    if (!allowedComplexities.has(metadata.complexity)) {
      errors.push(`${file}: unknown complexity "${metadata.complexity}"`);
    }
    const deps = Array.isArray(metadata.deps) ? metadata.deps : [];
    if (!Array.isArray(metadata.deps))
      errors.push(`${file}: deps must be an array`);
    if (!Array.isArray(metadata.tags))
      errors.push(`${file}: tags must be an array`);
    for (const tag of Array.isArray(metadata.tags) ? metadata.tags : []) {
      if (typeof tag !== "string" || !/^[a-z][a-z0-9-]*$/.test(tag)) {
        errors.push(`${file}: invalid test tag "${tag}"`);
      }
    }
    if (metadata.status === "review" && sectionIsEmpty(body, "Итог")) {
      errors.push(`${file}: review task has an empty "Итог" section`);
    }
    for (const dependency of deps) {
      if (!tasks.some((candidate) => candidate.metadata.id === dependency)) {
        errors.push(`${file}: broken dependency "${dependency}"`);
      }
    }
    if (
      ["done", "cancelled"].includes(metadata.status) &&
      !metadata.closed_at
    ) {
      errors.push(`${file}: closed task is missing "closed_at"`);
    }
    if (metadata.closed_at && !validDate(metadata.closed_at)) {
      errors.push(`${file}: invalid closed_at date "${metadata.closed_at}"`);
    }
    if (metadata.accepted && !validDate(metadata.accepted)) {
      errors.push(`${file}: invalid accepted date "${metadata.accepted}"`);
    }
  }

  function validDate(value) {
    return (
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    );
  }

  errors.push(...checkCycles(tasks));
  errors.push(...checkAdrNumbers(rootPath));
  errors.push(...checkSpecHistory(path.join(rootPath, "docs", "specs")));
  if (tasks.some(({ metadata }) => !Array.isArray(metadata.deps))) return errors;
  const read = (file) => {
    const actualPath = path.join(rootPath, "docs", "tasks", file);
    return fs.existsSync(actualPath)
      ? fs.readFileSync(actualPath, "utf8").replace(/\r\n/g, "\n")
      : undefined;
  };
  const actual = { board: read("BOARD.md"), archive: read("ARCHIVE.md") };
  // Archiving by age alone must not fail checks: accept boards generated on
  // any earlier day as long as they describe the current task files.
  const fresh = archiveCutoffDates(tasks, now).some((date) => {
    const expected = generateBoards(rootPath, date, tasks);
    return (
      expected.board === actual.board && expected.archive === actual.archive
    );
  });
  if (!fresh) {
    const expected = generateBoards(rootPath, now, tasks);
    if (expected.board !== actual.board)
      errors.push('docs/tasks/BOARD.md is stale; run "pnpm task board"');
    if (expected.archive !== actual.archive)
      errors.push('docs/tasks/ARCHIVE.md is stale; run "pnpm task board"');
  }
  return errors;
}

function checkSpecHistory(directory) {
  const marker =
    /^\s*(?:(?:[-*]\s+)?(?:\*\*)?изменено(?:\s|:)|#{1,6}\s+(?:правки\s+\d|что изменилось(?:\s|:|$)))|изменено\s+(?:\d{4}-\d{2}-\d{2}|по запросу пользователя)/iu;
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return checkSpecHistory(file);
    if (
      !entry.name.endsWith(".md") ||
      entry.name === "52-open-questions-archive.md"
    ) {
      return [];
    }
    return fs
      .readFileSync(file, "utf8")
      .split(/\r?\n/)
      .flatMap((line, index) =>
        marker.test(line)
          ? [`${file}:${index + 1}: describe the current rule and move history to an ADR or changelog`]
          : [],
      );
  });
}

function sectionIsEmpty(body, heading) {
  const lines = body.split(/\r?\n/);
  const headingIndex = lines.findIndex(
    (line) => line.trim() === `## ${heading}`,
  );
  if (headingIndex < 0) return true;
  const content = [];
  for (let index = headingIndex + 1; index < lines.length; index++) {
    if (/^##\s/.test(lines[index])) break;
    content.push(lines[index]);
  }
  const value = content.join("\n").trim();
  return !value || /^_.*_$/.test(value);
}

function checkCycles(tasks) {
  const errors = [];
  const byId = new Map(tasks.map((task) => [task.metadata.id, task]));
  const visited = new Set();
  const visiting = [];
  function visit(id) {
    if (visiting.includes(id)) {
      errors.push(
        `dependency cycle: ${[...visiting.slice(visiting.indexOf(id)), id].join(" -> ")}`,
      );
      return;
    }
    if (visited.has(id) || !byId.has(id)) return;
    visiting.push(id);
    const { deps } = byId.get(id).metadata;
    if (Array.isArray(deps)) {
      for (const dependency of deps) visit(dependency);
    }
    visiting.pop();
    visited.add(id);
  }
  for (const task of tasks) visit(task.metadata.id);
  return errors;
}

function checkAdrNumbers(rootPath) {
  const directory = path.join(rootPath, "docs", "decisions");
  if (!fs.existsSync(directory)) return [];
  const files = fs
    .readdirSync(directory)
    .filter((file) => /^\d{4}-.+\.md$/.test(file));
  const seen = new Map();
  const errors = [];
  for (const file of files) {
    const number = file.slice(0, 4);
    if (seen.has(number)) {
      errors.push(
        `duplicate ADR number ${number}: ${seen.get(number)}, ${file}`,
      );
    } else {
      seen.set(number, file);
    }
  }
  return errors;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const errors = checkTasks();
  if (errors.length) {
    console.error(errors.map((error) => `- ${error}`).join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Task metadata and generated boards are consistent.");
  }
}
