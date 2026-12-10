import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  checkCacheMatches,
  diffFingerprint,
  saveCheckCache,
} from "./check-fast-cache.mjs";

test("cached fast checks match the same base and changed file contents only", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vgdev-check-cache-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source.ts");
  fs.writeFileSync(source, "first");
  const files = ["source.ts"];
  const first = diffFingerprint(root, files, "base-a");
  const cache = path.join(root, ".git", "check-fast-cache.json");

  assert.notEqual(first, diffFingerprint(root, files, "base-b"));
  const otherWorktree = fs.mkdtempSync(
    path.join(os.tmpdir(), "vgdev-check-cache-"),
  );
  t.after(() => fs.rmSync(otherWorktree, { recursive: true, force: true }));
  fs.writeFileSync(path.join(otherWorktree, "source.ts"), "first");
  assert.notEqual(first, diffFingerprint(otherWorktree, files, "base-a"));
  saveCheckCache(cache, first);
  assert.equal(checkCacheMatches(cache, first), true);

  fs.writeFileSync(source, "second");
  assert.equal(
    checkCacheMatches(cache, diffFingerprint(root, files, "base-a")),
    false,
  );
  assert.notEqual(first, diffFingerprint(root, ["deleted.ts"], "base-a"));
});
