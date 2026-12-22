import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";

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

export async function readBlenderPrompt(root) {
  return readFile(
    resolve(root, "docs/agents/blender-building-and-lot-prompt.md"),
    "utf8",
  );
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
