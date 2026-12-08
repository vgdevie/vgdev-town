import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeBoards } from "./board.mjs";
import {
  loadTasks,
  milestoneFor,
  serializeFrontMatter,
} from "./metadata.mjs";

const defaultRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

export async function runTaskCommand(
  args,
  root = process.env.TASKS_ROOT ?? defaultRoot,
) {
  const [command, ...rest] = args;
  if (!command)
    throw new Error(
      "Usage: pnpm task <ready|show|start|review|done|accept|reject|new|board|check>",
    );
  if (command === "ready") return ready(rest, root);
  if (command === "show") return show(rest, root);
  if (command === "board") {
    writeBoards(root);
    console.log("Generated docs/tasks/BOARD.md and docs/tasks/ARCHIVE.md.");
    return;
  }
  if (command === "check") {
    const { checkTasks } = await import("./check.mjs");
    const errors = checkTasks(root);
    if (errors.length) throw new Error(errors.join("\n"));
    console.log("Task metadata and generated boards are consistent.");
    return;
  }
  if (command === "start") return transition(rest, root, "start");
  if (command === "review") return transition(rest, root, "review");
  if (command === "done") return transition(rest, root, "done");
  if (command === "accept") return transition(rest, root, "accept");
  if (command === "reject") return transition(rest, root, "reject");
  if (command === "new") return createTask(rest, root);
  throw new Error(`Unknown task command "${command}".`);
}

function ready(args, root) {
  const options = parseOptions(args);
  const filters = {
    owner: options.values.get("--owner"),
    milestone: options.values.get("--milestone"),
    stream: options.values.get("--stream"),
  };
  const tasks = loadTasks(root);
  const byId = new Map(tasks.map((task) => [task.metadata.id, task]));
  const available = tasks
    .filter(({ metadata }) => metadata.status === "todo")
    .filter(({ metadata }) =>
      (metadata.deps ?? []).every(
        (dependency) => byId.get(dependency)?.metadata.status !== "todo",
      ),
    )
    .filter(
      ({ metadata }) => !filters.owner || metadata.owner === filters.owner,
    )
    .filter(
      ({ metadata }) =>
        !filters.milestone || metadata.milestone === filters.milestone,
    )
    .filter(
      ({ metadata }) => !filters.stream || metadata.stream === filters.stream,
    )
    .sort(taskOrder)
    .map(({ metadata }) => ({
      id: metadata.id,
      title: metadata.title,
      complexity: metadata.complexity,
      reason: "all dependencies are not todo",
    }));
  if (options.flags.has("--json")) {
    console.log(JSON.stringify(available, null, 2));
    return;
  }
  if (!available.length) {
    console.log("No ready tasks match these filters.");
    return;
  }
  for (const task of available) {
    console.log(
      `${task.id}  ${task.title}  [${task.complexity}] — ${task.reason}`,
    );
  }
}

function show(args, root) {
  const { positionals, flags } = parseOptions(args);
  const id = positionals[0];
  if (!id) throw new Error("Usage: pnpm task show <ID> [--json]");
  const task = requireTask(root, id);
  const byId = new Map(
    loadTasks(root).map((entry) => [entry.metadata.id, entry]),
  );
  const specs = readSection(task.body, "Спеки")
    .split(/\r?\n/)
    .map((line) => line.match(/^\s*-\s*(.+)$/)?.[1])
    .filter(Boolean);
  const dependencies = (task.metadata.deps ?? []).map((dependency) => ({
    id: dependency,
    status: byId.get(dependency)?.metadata.status ?? "missing",
  }));
  const areas = task.metadata.tags ?? [];
  const checks = ["pnpm check:fast"];
  if (areas.includes("roads")) checks.push("pnpm test:road-goldens");
  if (areas.length) {
    const grep = areas.map((area) => `@${area}`).join("|");
    checks.push(`pnpm test:visual --grep "${grep}"`);
  }
  if (areas.includes("pwa")) checks.push('pnpm test:pwa --grep "@pwa"');
  const output = {
    ...task.metadata,
    path: path.relative(root, task.file).split(path.sep).join("/"),
    specs,
    dependencies,
    checks,
  };
  if (flags.has("--json")) console.log(JSON.stringify(output, null, 2));
  else {
    console.log(`${output.id}: ${output.title}`);
    console.log(
      `Status: ${output.status}; owner: ${output.owner}; complexity: ${output.complexity}`,
    );
    console.log(`Tags: ${areas.join(", ") || "(none)"}`);
    console.log(`Specs: ${specs.join(", ") || "(none)"}`);
    console.log(
      `Dependencies: ${dependencies.map((item) => `${item.id} (${item.status})`).join(", ") || "(none)"}`,
    );
    console.log(`Checks: ${checks.join(", ")}`);
  }
}

function transition(args, root, action) {
  const { positionals } = parseOptions(args);
  if (!positionals.length) {
    throw new Error(
      `Usage: pnpm task ${action} <ID${action === "accept" ? "…" : ""}>`,
    );
  }
  const ids = action === "reject" ? positionals.slice(0, 1) : positionals;
  for (const id of ids) {
    const task = requireTask(root, id);
    const metadata = { ...task.metadata };
    const body = task.body;
    const today = new Date().toISOString().slice(0, 10);
    if (action === "start") {
      requireStatus(metadata, ["todo", "review", "in-progress"], action);
      metadata.status = "in-progress";
      metadata.closed_at = null;
    } else if (action === "review") {
      requireStatus(metadata, ["in-progress"], action);
      for (const heading of ["Итог", "Проверить человеку"]) {
        if (sectionIsEmpty(body, heading)) {
          throw new Error(
            `${id}: fill "## ${heading}" before moving the task to review.`,
          );
        }
      }
      metadata.status = "review";
      metadata.closed_at = null;
    } else if (action === "done" || action === "accept") {
      requireStatus(
        metadata,
        action === "done" ? ["in-progress", "review"] : ["review"],
        action,
      );
      if (action === "accept") metadata.accepted = today;
      metadata.status = "done";
      metadata.closed_at = today;
      appendChangelog(root, metadata, body);
    } else if (action === "reject") {
      requireStatus(metadata, ["review"], action);
      const note = positionals.slice(1).join(" ").trim();
      if (!note)
        throw new Error(`Usage: pnpm task reject ${id} "<acceptance note>"`);
      metadata.status = "todo";
      metadata.accepted = null;
      metadata.closed_at = null;
      task.body = addAcceptanceNote(body, today, note);
    }
    fs.writeFileSync(
      task.file,
      serializeFrontMatter(metadata, task.body ?? body),
    );
    console.log(`${id}: ${metadata.status}`);
  }
  writeBoards(root);
}

function createTask(args, root) {
  const { positionals, values } = parseOptions(args);
  const [stream, ...titleParts] = positionals;
  const title = titleParts.join(" ").trim();
  if (!["A", "B", "C", "E", "T"].includes(stream) || !title) {
    throw new Error(
      'Usage: pnpm task new <A|B|C|E|T> "<title>" [--deps ID,ID] [--complexity standard|heavy]',
    );
  }
  const tasks = loadTasks(root);
  const id = nextId(tasks, stream);
  const deps = (values.get("--deps") ?? "")
    .split(",")
    .map((dependency) => dependency.trim())
    .filter(Boolean);
  const complexity = values.get("--complexity") ?? "standard";
  if (!["standard", "heavy"].includes(complexity)) {
    throw new Error("--complexity must be standard or heavy");
  }
  const metadata = {
    id,
    title,
    status: "todo",
    stream,
    owner: "agent",
    deps,
    complexity,
    complexity_reason:
      "Задача создана через CLI; уточнить причину при формулировании.",
    milestone:
      stream === "A" ? id.match(/^M\d+/)[0] : milestoneFor(`${stream}-1`),
    tags: [],
    accepted: null,
    closed_at: null,
  };
  const relativeDirectory =
    stream === "A"
      ? path.join("A-engine")
      : { B: "B-maps", C: "C-buildings", E: "E-extras", T: "T-tooling" }[
          stream
        ];
  const file = path.join(root, "docs", "tasks", relativeDirectory, `${id}.md`);
  if (fs.existsSync(file)) throw new Error(`Task file already exists: ${file}`);
  const template = fs
    .readFileSync(path.join(root, "docs", "tasks", "_template.md"), "utf8")
    .replaceAll("{{ID}}", id)
    .replaceAll("{{TITLE}}", title)
    .replaceAll("{{STREAM}}", stream);
  const body = template.replace(/^---[\s\S]*?^---\s*/m, "");
  fs.writeFileSync(file, serializeFrontMatter(metadata, body));
  writeBoards(root);
  console.log(
    `Created ${id} at ${path.relative(root, file).split(path.sep).join("/")}.`,
  );
}

function nextId(tasks, stream) {
  const matching = tasks
    .map(({ metadata }) => metadata.id)
    .filter((id) =>
      stream === "A" ? /^M\d+-\d+$/.test(id) : id.startsWith(`${stream}-`),
    );
  if (stream === "A") {
    const latestMilestone = Math.max(
      0,
      ...matching.map((id) => Number(id.match(/^M(\d+)/)[1])),
    );
    const latestNumber = Math.max(
      0,
      ...matching
        .filter((id) => id.startsWith(`M${latestMilestone}-`))
        .map((id) => Number(id.split("-")[1])),
    );
    return `M${latestMilestone}-${String(latestNumber + 1).padStart(2, "0")}`;
  }
  const latestNumber = Math.max(
    0,
    ...matching.map((id) => Number(id.split("-")[1])),
  );
  return `${stream}-${String(latestNumber + 1).padStart(2, "0")}`;
}

function requireTask(root, id) {
  const task = loadTasks(root).find(
    (candidate) => candidate.metadata.id === id,
  );
  if (!task) throw new Error(`Unknown task "${id}".`);
  return task;
}

function requireStatus(metadata, expected, action) {
  if (!expected.includes(metadata.status)) {
    throw new Error(
      `${metadata.id}: cannot ${action} a task with status "${metadata.status}".`,
    );
  }
}

function readSection(body, heading) {
  const headings = body.split(/^## .+$/m);
  const names = [...body.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
  const index = names.indexOf(heading);
  return index < 0 ? "" : (headings[index + 1] ?? "");
}

function sectionIsEmpty(body, heading) {
  const section = readSection(body, heading).trim();
  return !section || /^_.*_$/.test(section);
}

function addAcceptanceNote(body, date, note) {
  const heading = "## Замечания приёмки";
  if (!body.includes(heading))
    return `${body.trimEnd()}\n\n${heading}\n\n- ${date}: ${note}\n`;
  return body.replace(heading, `${heading}\n\n- ${date}: ${note}`);
}

function appendChangelog(root, metadata, body) {
  const result = readSection(body, "Итог")
    .trim()
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*]\s*/, "").trim())
    .find(Boolean);
  if (!result)
    throw new Error(`${metadata.id}: "Итог" must not be empty before closing.`);
  const today = new Date().toISOString().slice(0, 10);
  const monthFile = path.join(
    root,
    "docs",
    "changelog",
    `${today.slice(0, 7)}.md`,
  );
  fs.mkdirSync(path.dirname(monthFile), { recursive: true });
  const entry = `- ${today} ${metadata.id} — ${result.replace(/^[-*_]+|[-*_]+$/g, "")}`;
  if (!fs.existsSync(monthFile)) {
    fs.writeFileSync(monthFile, `# ${today.slice(0, 7)}\n\n${entry}\n`);
  } else {
    const existing = fs.readFileSync(monthFile, "utf8");
    if (!existing.includes(`${today} ${metadata.id} —`)) {
      fs.appendFileSync(monthFile, `${entry}\n`);
    }
  }
  updateChangelogIndex(root);
}

function updateChangelogIndex(root) {
  const directory = path.join(root, "docs", "changelog");
  const months = fs.existsSync(directory)
    ? fs
        .readdirSync(directory)
        .filter((name) => /^\d{4}-\d{2}\.md$/.test(name))
        .map((name) => name.slice(0, 7))
        .sort()
        .reverse()
    : [];
  const index = [
    "# Changelog",
    "",
    "История изменений сгруппирована по месяцам.",
    "",
    ...months.map((month) => `- [${month}](docs/changelog/${month}.md)`),
    "",
  ].join("\n");
  const indexPath = path.join(root, "CHANGELOG.md");
  if (
    !fs.existsSync(indexPath) ||
    fs.readFileSync(indexPath, "utf8") !== index
  ) {
    fs.writeFileSync(indexPath, index);
  }
}

function taskOrder(left, right) {
  const milestoneOrder = (task) => {
    const match = task.metadata.milestone.match(/^M(\d+)$/);
    if (match) return Number(match[1]);
    return task.metadata.milestone === "E" ? 10 : 11;
  };
  const a = left.metadata.id.match(/^([A-Z]+)(\d*)-(\d+)$/);
  const b = right.metadata.id.match(/^([A-Z]+)(\d*)-(\d+)$/);
  return (
    milestoneOrder(left) - milestoneOrder(right) ||
    Number(a?.[3] ?? 0) - Number(b?.[3] ?? 0)
  );
}

function parseOptions(args) {
  const positionals = [];
  const values = new Map();
  const flags = new Set();
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === "--json") {
      flags.add(argument);
    } else if (argument.startsWith("--")) {
      const value = args[index + 1];
      if (!value || value.startsWith("--"))
        throw new Error(`Expected a value after ${argument}.`);
      values.set(argument, value);
      index++;
    } else {
      positionals.push(argument);
    }
  }
  return { positionals, values, flags };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  runTaskCommand(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
