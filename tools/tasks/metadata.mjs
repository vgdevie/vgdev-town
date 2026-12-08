import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const TASK_ID_PATTERN = /^(?:M\d+-\d+|[BCE]-\d+|T-\d+)$/;
export const TASK_STATUSES = [
  "todo",
  "in-progress",
  "review",
  "done",
  "cancelled",
];
export const TASK_FIELDS = [
  "id",
  "title",
  "status",
  "stream",
  "owner",
  "deps",
  "complexity",
  "complexity_reason",
  "milestone",
  "tags",
  "accepted",
  "closed_at",
];

export function taskFiles(root) {
  const directory = path.join(root, "docs", "tasks");
  return walk(directory)
    .filter((file) => file.endsWith(".md"))
    .filter((file) => {
      const name = path.basename(file, ".md");
      return TASK_ID_PATTERN.test(name);
    })
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(file) : [file];
  });
}

export function parseFrontMatter(source, file = "task") {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) throw new Error(`${file}: missing YAML front matter`);
  const metadata = {};
  for (const line of match[1].split(/\r?\n/)) {
    const field = line.match(/^([a-z_]+):\s*(.*?)\s*$/);
    if (!field) throw new Error(`${file}: invalid front matter line: ${line}`);
    const [, key, value] = field;
    try {
      metadata[key] = value === "null" ? null : JSON.parse(value);
    } catch {
      metadata[key] = value;
    }
  }
  return { metadata, body: source.slice(match[0].length) };
}

export function serializeFrontMatter(metadata, body) {
  const lines = TASK_FIELDS.map((field) => {
    const value = metadata[field];
    if (value === null) return `${field}: null`;
    return `${field}: ${JSON.stringify(value)}`;
  });
  return `---\n${lines.join("\n")}\n---\n\n${body.replace(/^\n+/, "")}`;
}

export function loadTasks(root) {
  return taskFiles(root).map((file) => {
    const { metadata, body } = parseFrontMatter(
      fs.readFileSync(file, "utf8"),
      file,
    );
    return { file, metadata, body };
  });
}

export function milestoneFor(id) {
  if (id.startsWith("M")) return id.match(/^M\d+/)[0];
  if (id.startsWith("B-")) return "M2";
  if (id.startsWith("C-")) return "M7";
  return id.split("-")[0];
}

export function streamFor(id) {
  return id.startsWith("M") ? "A" : id.split("-")[0];
}

export function readLegacyTask(source, file, root) {
  const id = path.basename(file, ".md");
  const header = source.match(/^#\s+([A-Z0-9-]+)\s+(.+?)\s*$/m);
  if (!header || header[1] !== id) {
    throw new Error(`${file}: task heading must begin with "${id}"`);
  }
  const table = new Map(
    [...source.matchAll(/^\|\s*([^|]+?)\s*\|\s*(.*?)\s*\|\s*$/gm)].map(
      ([, key, value]) => [key.trim(), value.trim()],
    ),
  );
  const required = ["Статус", "Поток", "Исполнитель", "Зависит от"];
  for (const field of required) {
    if (!table.has(field)) throw new Error(`${file}: missing "${field}"`);
  }
  const status = table.get("Статус");
  if (!TASK_STATUSES.includes(status)) {
    throw new Error(`${file}: unknown status "${status}"`);
  }
  const owner = table.get("Исполнитель");
  const deps = table
    .get("Зависит от")
    .split(",")
    .map((dependency) => dependency.trim())
    .filter((dependency) => dependency && dependency !== "—");
  const rawComplexity = table.get("Сложность") ?? "";
  const complexityMatch = rawComplexity.match(
    /^(heavy|standard)(?:\s*[—-]\s*(.*))?$/,
  );
  const complexity = complexityMatch?.[1] ?? "standard";
  const complexityReason =
    complexityMatch?.[2]?.trim() ??
    "Оценка не была задана до введения обязательного поля сложности.";
  const body = removeLegacyMetadata(source);

  return {
    metadata: {
      id,
      title: header[2],
      status,
      stream: streamFor(id),
      owner,
      deps,
      complexity,
      complexity_reason: complexityReason,
      milestone: milestoneFor(id),
      tags: inferTags(id, header[2], body, status),
      accepted: null,
      closed_at: ["done", "cancelled"].includes(status)
        ? gitDate(root, file)
        : null,
    },
    body,
  };
}

function removeLegacyMetadata(source) {
  const lines = source.split(/\r?\n/);
  const heading = lines.findIndex((line) => /^#\s+/.test(line));
  const tableStart = lines.findIndex(
    (line, index) => index > heading && /^\|\s*Поле\s*\|/.test(line),
  );
  if (tableStart < 0) throw new Error("Missing task metadata table");
  let tableEnd = tableStart;
  while (tableEnd < lines.length && /^\|/.test(lines[tableEnd])) tableEnd++;
  while (tableEnd < lines.length && lines[tableEnd].trim() === "") tableEnd++;
  return [...lines.slice(0, tableStart), ...lines.slice(tableEnd)].join("\n");
}

function gitDate(root, file) {
  try {
    const date =
      execFileSync("git", ["log", "-1", "--format=%cs", "--", file], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() || null;
    if (!date) throw new Error("no committed close date");
    return date;
  } catch (error) {
    throw new Error(`${file}: cannot determine closed_at from git history`, {
      cause: error,
    });
  }
}

function inferTags(id, title, body, status) {
  if (status === "done" || status === "cancelled") return [];
  const text = `${id} ${title} ${body}`.toLowerCase();
  const tags = new Set();
  if (id.startsWith("M4-")) tags.add("roads");
  if (id.startsWith("M5-")) tags.add("traffic");
  if (id.startsWith("C-")) tags.add("buildings");
  if (id.startsWith("B-") || id.startsWith("E-")) tags.add("worldgen");
  if (/дорог|шоссе|съезд|перекрёст|полос/.test(text)) tags.add("roads");
  if (/трафик|машин|поезд|полосы движения/.test(text)) tags.add("traffic");
  if (/рельеф|высот|склон|грунт|горн|берег/.test(text)) tags.add("terrain");
  if (/вод|рек|гидр|озёр|озер|мор/.test(text)) tags.add("water");
  if (/стен|набереж|обрыв/.test(text)) tags.add("walls");
  if (/чанк|стриминг|кольцо туман/.test(text)) tags.add("chunks");
  if (/интерфейс|панел|меню|ui|камера|инструмент/.test(text)) tags.add("ui");
  if (/здани|фасад|ассет/.test(text)) tags.add("buildings");
  if (/pwa|оффлайн|обновлени приложения/.test(text)) tags.add("pwa");
  if (!tags.size && id.startsWith("M")) tags.add("chunks");
  return [...tags].sort();
}
