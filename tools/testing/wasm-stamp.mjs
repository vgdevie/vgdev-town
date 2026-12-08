import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const stampPath = path.join(root, "node_modules", ".cache", "wasm-source-hash");
const recordOnly = process.argv.includes("--record");
const crates = ["sim-core", "map-core"];
const outputs = crates.flatMap((crate) => {
  const name = crate.replaceAll("-", "_");
  return [`${name}.js`, `${name}.d.ts`, `${name}_bg.wasm`].map((file) =>
    path.join(root, "packages", crate, "pkg", file),
  );
});

function filesBelow(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? filesBelow(file) : [file];
  });
}

const inputs = [
  ...crates.flatMap((crate) => [
    ...filesBelow(path.join(root, "packages", crate, "src")),
    path.join(root, "packages", crate, "Cargo.toml"),
  ]),
  path.join(root, "Cargo.lock"),
].sort();
const hash = createHash("sha256");
for (const file of inputs) {
  hash.update(path.relative(root, file).replaceAll("\\", "/"));
  hash.update(fs.readFileSync(file));
}
const digest = hash.digest("hex");

if (recordOnly) {
  fs.mkdirSync(path.dirname(stampPath), { recursive: true });
  fs.writeFileSync(stampPath, `${digest}\n`);
} else if (
  outputs.some((file) => !fs.existsSync(file)) ||
  !fs.existsSync(stampPath) ||
  fs.readFileSync(stampPath, "utf8").trim() !== digest
) {
  execFileSync("pnpm", ["build:wasm"], {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}
