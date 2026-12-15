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
