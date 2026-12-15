import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadTasks } from "./metadata.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const taskRoot = path.join(root, "docs", "tasks");
const dayMs = 24 * 60 * 60 * 1000;
const archiveAfterDays = 14;

function row(task) {
  const { metadata } = task;
  const href = path.relative(taskRoot, task.file).split(path.sep).join("/");
  const deps = metadata.deps.length ? metadata.deps.join(", ") : "—";
  return `| [${metadata.id}](${href}) | ${metadata.title} | ${metadata.stream} | ${metadata.owner} | ${deps} | ${metadata.complexity} | ${metadata.status} |`;
}

function table(tasks) {
  return [
    "| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |",
    "|---|---|---|---|---|---|---|",
    ...tasks.map(row),
  ].join("\n");
}

function taskOrder(left, right) {
  const a = left.metadata.id.match(/^([A-Z]+)(\d*)-(\d+)$/);
  const b = right.metadata.id.match(/^([A-Z]+)(\d*)-(\d+)$/);
  return (
    (a?.[1] ?? "").localeCompare(b?.[1] ?? "") ||
    Number(a?.[2] ?? 0) - Number(b?.[2] ?? 0) ||
    Number(a?.[3] ?? 0) - Number(b?.[3] ?? 0)
  );
}

function isArchived(task, now) {
  const { status, closed_at: closedAt } = task.metadata;
  if (!["done", "cancelled"].includes(status) || !closedAt) return false;
  const closed = Date.parse(`${closedAt}T00:00:00Z`);
  return (
    Number.isFinite(closed) &&
    now.getTime() - closed >= archiveAfterDays * dayMs
  );
}

/**
 * Dates at which the archive split changes, up to `now`: boards generated on
 * any earlier day equal the boards for one of these dates.
 */
export function archiveCutoffDates(tasks, now = new Date()) {
  const dates = new Map([[0, new Date(0)]]);
  for (const { metadata } of tasks) {
    const closed = Date.parse(`${metadata.closed_at}T00:00:00Z`);
    const cutoff = closed + archiveAfterDays * dayMs;
    if (Number.isFinite(cutoff) && cutoff <= now.getTime())
      dates.set(cutoff, new Date(cutoff));
  }
  dates.set(now.getTime(), now);
  return [...dates.values()];
}

export function generateBoards(
  rootPath = root,
  now = new Date(),
  loaded = loadTasks(rootPath),
) {
  const tasks = [...loaded].sort(taskOrder);
  const archived = tasks.filter((task) => isArchived(task, now));
  const active = tasks.filter((task) => !isArchived(task, now));
  const lines = [
    "# Доска задач",
    "",
    "> Генерируется командой `pnpm task board`; не править руками.",
    "",
    "Статусы: `todo` → `in-progress` → `review` → `done`; `cancelled` — отменена.",
    "Задачи берутся по зависимостям из front matter; `review` не блокирует следующую задачу.",
    "",
    "## Задачи по этапам",
    "",
  ];

  for (let milestone = 0; milestone <= 9; milestone++) {
    const name = `M${milestone}`;
    const group = active.filter((task) => task.metadata.milestone === name);
    if (!group.length) continue;
    lines.push(`### ${name}`, "", table(group), "");
  }
  for (const stream of ["E", "T"]) {
    const group = active.filter((task) => task.metadata.milestone === stream);
    if (!group.length) continue;
    lines.push(`### Поток ${stream}`, "", table(group), "");
  }

  const sections = fs
    .readFileSync(
      path.join(rootPath, "docs", "tasks", "BOARD-sections.md"),
      "utf8",
    )
    .replace(/\r\n/g, "\n");
  lines.push(sections.trimEnd(), "");
  const board = `${lines.join("\n").trimEnd()}\n`;
  const archive = [
    "# Архив закрытых задач",
    "",
    `Задачи со статусом \`done\` или \`cancelled\`, закрытые не менее ${archiveAfterDays} дней назад.`,
    "",
    archived.length ? table(archived) : "Архив пока пуст.",
    "",
  ].join("\n");
  return { board, archive };
}

export function writeBoards(rootPath = root, now = new Date()) {
  const { board, archive } = generateBoards(rootPath, now);
  fs.writeFileSync(path.join(rootPath, "docs", "tasks", "BOARD.md"), board);
  fs.writeFileSync(path.join(rootPath, "docs", "tasks", "ARCHIVE.md"), archive);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  writeBoards();
  console.log("Generated docs/tasks/BOARD.md and docs/tasks/ARCHIVE.md.");
}
