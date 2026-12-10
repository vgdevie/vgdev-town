import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { editedFilePath } from "./hook-input.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const input = await new Promise((resolve, reject) => {
  let data = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    data += chunk;
  });
  process.stdin.on("end", () => resolve(data));
  process.stdin.on("error", reject);
});

let event;
try {
  event = JSON.parse(input);
} catch (error) {
  throw new Error("Claude PostToolUse hook did not receive valid JSON input.", {
    cause: error,
  });
}

const editedPath = editedFilePath(event);
const absolutePath = path.resolve(root, editedPath);
const relativePath = path.relative(root, absolutePath);
if (
  relativePath === ".." ||
  relativePath.startsWith(`..${path.sep}`) ||
  path.isAbsolute(relativePath)
) {
  throw new Error(`Edited file is outside the repository: ${editedPath}`);
}
const normalizedPath = relativePath.replaceAll("\\", "/");
if (!/\.(?:ts|tsx|mjs|js)$/.test(normalizedPath)) process.exit(0);

const result = spawnSync(
  "pnpm",
  ["exec", "eslint", normalizedPath, "--max-warnings=0"],
  {
    cwd: root,
    env: process.env,
    shell: process.platform === "win32",
    stdio: "inherit",
    timeout: 30_000,
  },
);
if (result.error) {
  if (result.error.code === "ETIMEDOUT") {
    throw new Error(
      `Focused checks exceeded the 30 second hook timeout: ${editedPath}`,
    );
  }
  throw result.error;
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}
