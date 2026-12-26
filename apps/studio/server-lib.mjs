import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js/index-native.js";
import { modelCheckRules } from "../../tools/blender/check-rules.mjs";

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function assertStudioSha(baseSha256, currentText) {
  if (baseSha256 && baseSha256 !== sha256(currentText)) {
    const error = new Error("Studio file changed since it was read");
    error.code = "STUDIO_CONFLICT";
    throw error;
  }
}

export function allowedStudioWrite(root, target) {
  const absoluteRoot = resolve(root);
  const absoluteTarget = resolve(target);
  const rel = relative(absoluteRoot, absoluteTarget).split(sep).join("/");
  if (rel.startsWith("../") || rel === ".." || rel.includes("\0")) return false;
  if (/^assets\/buildings\/[^/]+\/gameplay\.json$/.test(rel)) return true;
  if (/^assets\/registry\/(categories|tags|id-aliases)\.json$/.test(rel))
    return true;
  return false;
}

export async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function readBlenderPromptFiles(root) {
  const prompt = await readFile(
    resolve(root, "docs/agents/blender-building-and-lot-prompt.md"),
    "utf8",
  );
  const scripts = resolve(root, "tools/blender/scripts");
  const schema = await readFile(
    resolve(root, "packages/shared/schemas/building-ref-notes.schema.json"),
    "utf8",
  );
  const files = await Promise.all(
    ["external_check.py", "main.py", "check.py", "material_roles.py"].map(
      async (name) => {
        let content = await readFile(resolve(scripts, name), "utf8");
        if (name === "external_check.py") {
          content = content
            .replace("__VGDEV_RULES__", JSON.stringify(JSON.stringify(modelCheckRules)))
            .replace("__VGDEV_NOTES_SCHEMA__", JSON.stringify(JSON.stringify(JSON.parse(schema))));
        }
        return { name, content: `${content.trimEnd()}\n`.replaceAll("\r\n", "\n") };
      },
    ),
  );
  const list = async (name) =>
    Object.keys((await readJson(resolve(root, `assets/registry/${name}.json`)))[name])
      .map((id) => `\`${id}\``)
      .join(", ");
  const lists = `## Категории и теги\n\nКатегории: ${await list("categories")}.\n\nТеги: ${await list("tags")}.`;
  return { instruction: `${prompt.trimEnd()}\n\n${lists}\n`.replaceAll("\r\n", "\n"), files };
}

export async function readBlenderPrompt(root) {
  const { instruction, files } = await readBlenderPromptFiles(root);
  const blocks = files.map(({ name, content }) =>
    `### ${name}\n\n\`\`\`python\n${content.trimEnd()}\n\`\`\``,
  );
  return `${instruction}\n## Скрипты автономной проверки\n\n${blocks.join("\n\n")}\n`.replaceAll("\r\n", "\n");
}

export async function readBlenderAgentPackage(root) {
  const { instruction, files } = await readBlenderPromptFiles(root);
  const zip = new ZipWriter(new Uint8ArrayWriter());
  await zip.add("prompt.md", new TextReader(instruction));
  for (const { name, content } of files) {
    await zip.add(`validator/${name}`, new TextReader(content));
  }
  return zip.close();
}

export async function atomicWriteJson(target, value, options = {}) {
  if (!allowedStudioWrite(options.root, target)) {
    const error = new Error("Write path is outside the studio allowlist");
    error.code = "STUDIO_WRITE_FORBIDDEN";
    throw error;
  }
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const hash = sha256(text);
  await mkdir(dirname(target), { recursive: true });
  const temp = `${target}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temp, text, "utf8");
  await rename(temp, target);
  return { sha256: hash, text };
}
