import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { catalogAdd, catalogList } from "./catalog.mjs";

test("catalog add and list registers building metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "vgdev-catalog-"));
  const asset = join(root, "school");
  await mkdir(asset);
  await writeFile(
    join(asset, "description.json"),
    JSON.stringify({
      id: "core:building/school_5x3",
      class: { type: "civic" },
      footprint_tiles: [5, 3],
      tags: ["school"],
    }),
  );
  await writeFile(
    join(asset, "asset.json"),
    JSON.stringify({ version: 2, tags: ["education", "school"] }),
  );
  const catalog = join(root, "catalog.json");
  const entry = await catalogAdd(asset, catalog);
  assert.deepEqual(entry, {
    id: "core:building/school_5x3",
    class: "civic",
    footprint: [5, 3],
    tags: ["education", "school"],
    version: 2,
  });
  assert.deepEqual(await catalogList(catalog), [entry]);
  await readFile(catalog, "utf8");
});

test("catalog add writes resolved gameplay metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "vgdev-catalog-gameplay-"));
  const asset = join(root, "school");
  await mkdir(asset);
  await writeFile(
    join(asset, "description.json"),
    JSON.stringify({
      id: "core:building/school",
      footprint_tiles: [4, 4],
    }),
  );
  await writeFile(
    join(asset, "asset.json"),
    JSON.stringify({ id: "core:building/school", version: 1, size_px: [128, 45, 128] }),
  );
  await writeFile(
    join(asset, "gameplay.json"),
    JSON.stringify({
      schema: "building-gameplay/1",
      id: "core:building/school",
      name: { en: "School" },
      status: "approved",
      category: "civic/education",
      tags: ["school"],
    }),
  );
  const catalog = join(root, "catalog.json");
  const entry = await catalogAdd(asset, catalog);
  assert.equal(entry.status, "approved");
  assert.equal(entry.category, "civic/education");
  assert.deepEqual(entry.tags, ["school"]);
  assert.equal(entry.preview, "preview.png");
});
