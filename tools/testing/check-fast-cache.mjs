import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function diffFingerprint(root, files, baseCommit = "") {
  const hash = createHash("sha256")
    .update(
      process.platform === "win32"
        ? path.resolve(root).toLowerCase()
        : path.resolve(root),
    )
    .update(baseCommit);
  for (const file of [...files].sort()) {
    hash.update(file);
    hash.update("\0");
    const absolute = path.join(root, file);
    hash.update(
      fs.existsSync(absolute) ? fs.readFileSync(absolute) : "<deleted>",
    );
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function checkCachePath(root) {
  const gitPath = execFileSync(
    "git",
    ["rev-parse", "--git-path", "check-fast-cache.json"],
    { cwd: root, encoding: "utf8" },
  ).trim();
  return path.resolve(root, gitPath);
}

export function checkCacheMatches(cache, fingerprint) {
  if (!fs.existsSync(cache)) return false;
  return JSON.parse(fs.readFileSync(cache, "utf8")).fingerprint === fingerprint;
}

export function saveCheckCache(cache, fingerprint) {
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, JSON.stringify({ fingerprint }, null, 2));
}
