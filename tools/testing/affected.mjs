import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const areas = JSON.parse(
  fs.readFileSync(path.join(root, "tools", "testing", "areas.json"), "utf8"),
);
const everyArea = Object.keys(areas);

function globRegex(glob) {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^${escaped
      .replace(/\*\*/g, "\u0000")
      .replace(/\*/g, "[^/]*")
      .replace(/\u0000/g, ".*")
      .replace(
        /\\\{([^}]+)\\\}/g,
        (_, values) => `(?:${values.split(",").join("|")})`,
      )}$`,
  );
}

export function areasForFiles(files) {
  return affectedAreas(files).areas;
}

export function changedFiles(base, cwd = root) {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const commands = [
    ["diff", "--name-only", "-z"],
    ["diff", "--cached", "--name-only", "-z"],
    ["ls-files", "--others", "--exclude-standard", "-z"],
  ];
  if (base !== undefined) {
    const resolve = (ref) =>
      git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).trim();
    let commit;
    try {
      commit = resolve(base);
    } catch (error) {
      if (base !== "origin/main") {
        throw new Error(
          `Cannot resolve base ref "${base}". Fetch it or specify --base <ref>.`,
          { cause: error },
        );
      }
      const upstream = git("rev-parse", "--abbrev-ref", "@{upstream}").trim();
      commit = resolve(upstream);
      console.log(`origin/main is unavailable; using upstream ${upstream}.`);
    }
    commands.unshift(["diff", "--name-only", "-z", `${commit}...HEAD`]);
  }
  return [
    ...new Set(commands.flatMap((args) => git(...args).split("\0").filter(Boolean))),
  ].sort();
}

export function affectedAreas(files) {
  if (!files.length)
    return {
      files,
      areas: everyArea,
      reasons: ["no changed files; run all areas"],
    };
  const normalized = files.map((file) =>
    file.replaceAll("\\", "/").replace(/^\.\//, ""),
  );
  const allAreas = normalized.filter(
    (file) =>
      /^(?:package\.json|pnpm-lock\.yaml)$/.test(file) ||
      file.startsWith("packages/shared/") ||
      /(^|\/)(worker-protocol|sim-worker|mesh-protocol)\.(ts|rs)$/.test(file) ||
      /^apps\/game\/(?:package\.json|(?:playwright|vite)\.config\.ts|src\/(?:main|bridge\/simulation-client)\.ts)$/.test(file) ||
      file.startsWith("apps/game/visual-tests/") ||
      /^apps\/game\/src\/render\/(engine|scene|graphics|render-recovery)\.ts$/.test(file),
  );
  if (allAreas.length) {
    return {
      files,
      areas: everyArea,
      reasons: [`shared code or test infrastructure: ${allAreas.join(", ")}`],
    };
  }
  const matches = everyArea
    .map((area) => {
      const patterns = areas[area].paths.map(globRegex);
      const paths = normalized.filter((file) =>
        patterns.some((regex) => regex.test(file)),
      );
      return [area, paths];
    })
    .filter(([, paths]) => paths.length);
  return {
    files,
    areas: matches.map(([area]) => area),
    reasons: matches.map(([area, paths]) => `${area}: ${paths.join(", ")}`),
  };
}

export { areas };
