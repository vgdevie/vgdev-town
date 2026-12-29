import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  affectedAreas,
  changedFiles,
  changedVisualSpecs,
} from "./affected.mjs";
import { createRunner } from "./run-step.mjs";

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

const runStep = createRunner({ quiet, cwd: root });

function run(args) {
  runStep(`pnpm ${args[0]}`, process.execPath, [
    process.env.npm_execpath,
    ...args,
  ]);
}

if (!process.env.npm_execpath) {
  throw new Error("Run this command with pnpm test:affected.");
}
const files = changedFiles(base);
const { areas, reasons } = affectedAreas(files);
run([
  "check:fast",
  "--base",
  base,
  "--skip-if-current",
  ...(quiet ? ["--quiet"] : []),
]);
console.log(`Affected areas: ${areas.join(", ") || "none"}`);
if (!quiet) for (const reason of reasons) console.log(`- ${reason}`);
if (areas.includes("roads")) run(["test:road-goldens"]);
if (areas.length) {
  const grep = areas.map((area) => `@${area}`).join("|");
  run(["test:visual", "--grep", grep]);
}
const visualSpecs = changedVisualSpecs(files, areas).map((file) =>
  file.slice("apps/game/".length),
);
if (visualSpecs.length) run(["test:visual", ...visualSpecs]);
if (areas.includes("pwa")) run(["test:pwa", "--grep", "@pwa"]);
if (!areas.length && !visualSpecs.length) {
  console.log("No tagged Playwright areas or visual specs are affected.");
}
console.log("test:affected passed.");
