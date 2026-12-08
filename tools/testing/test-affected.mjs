import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { affectedAreas, changedFiles } from "./affected.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const baseIndex = process.argv.indexOf("--base");
const base = baseIndex >= 0 ? process.argv[baseIndex + 1] : "origin/main";
if (baseIndex >= 0 && (!base || base.startsWith("--"))) {
  throw new Error("--base requires a git ref.");
}
const quiet = process.argv.includes("--quiet");

function run(args) {
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd: root,
    stdio: quiet ? ["ignore", "ignore", "inherit"] : "inherit",
  });
}

if (!process.env.npm_execpath) {
  throw new Error("Run this command with pnpm test:affected.");
}
const files = changedFiles(base);
const { areas, reasons } = affectedAreas(files);
run(["check:fast", "--base", base, ...(quiet ? ["--quiet"] : [])]);
console.log(`Affected areas: ${areas.join(", ") || "none"}`);
for (const reason of reasons) console.log(`- ${reason}`);
if (areas.includes("roads")) run(["test:road-goldens"]);
if (!areas.length) {
  console.log("No tagged Playwright areas are affected.");
} else {
  const grep = areas.map((area) => `@${area}`).join("|");
  run(["test:visual", "--grep", grep]);
  if (areas.includes("pwa")) run(["test:pwa", "--grep", "@pwa"]);
}
