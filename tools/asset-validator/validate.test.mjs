import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { validateAsset } from "./validate.mjs";
import {
  areaTriangleAllowance,
  modelLod1TriangleBudget,
} from "./building-lods.mjs";
import { runCli } from "../building-description/cli.mjs";

test("LOD allowance grows with area, not aspect ratio, above the base footprint", () => {
  assert.deepEqual(areaTriangleAllowance([1, 1]), [0, 0, 0]);
  assert.deepEqual(areaTriangleAllowance([4, 4]), [0, 0, 0]);
  assert.deepEqual(areaTriangleAllowance([10, 10]), [1344, 1176, 84]);
  assert.deepEqual(
    areaTriangleAllowance([5, 20]),
    areaTriangleAllowance([10, 10]),
  );
});

test("model LOD1 budget scales with mass outlines between 300 and 600", () => {
  const polygon = (n) => ({
    name: `m${n}`,
    bbox_m: [0, 0, 20, 20],
    floors: 1,
    roof: { type: "flat" },
    polygon_m: Array.from({ length: n }, (_, i) => [
      10 + 10 * Math.cos((2 * Math.PI * i) / n),
      10 + 10 * Math.sin((2 * Math.PI * i) / n),
    ]),
  });
  assert.equal(modelLod1TriangleBudget([polygon(4)]), 300);
  assert.equal(
    modelLod1TriangleBudget([3, 14, 16, 14, 16, 14, 16].map(polygon)),
    388,
  );
  assert.equal(modelLod1TriangleBudget(Array(12).fill(polygon(16))), 600);
});

async function mutateGlb(path, edit) {
  const glb = await readFile(path);
  const oldJsonEnd = 20 + glb.readUInt32LE(12);
  const gltf = JSON.parse(glb.toString("utf8", 20, oldJsonEnd));
  edit(gltf);
  const json = Buffer.from(JSON.stringify(gltf));
  const padding = Buffer.alloc((4 - (json.length % 4)) % 4, 0x20);
  const updated = Buffer.concat([
    glb.subarray(0, 20),
    json,
    padding,
    glb.subarray(oldJsonEnd),
  ]);
  updated.writeUInt32LE(updated.length, 8);
  updated.writeUInt32LE(json.length + padding.length, 12);
  await writeFile(path, updated);
}

test("rejects an unknown building category", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "vgdev-asset-"));
  t.after(() => rm(directory, { recursive: true }));
  await writeFile(
    join(directory, "description.json"),
    await readFile(
      new URL("../building-description/fixtures/valid.json", import.meta.url),
    ),
  );
  await writeFile(
    join(directory, "gameplay.json"),
    JSON.stringify({
      schema: "building-gameplay/1",
      category: "civic/unknown",
    }),
  );
  const report = await validateAsset(directory);
  assert.ok(
    report.errors.some((item) => item.code === "GAMEPLAY_CATEGORY_UNKNOWN"),
  );
  assert.ok(
    !report.errors.some(
      (item) => item.code === "GAMEPLAY_REGISTRY_SCHEMA_INVALID",
    ),
  );
});

test("reports missing build artifacts and unknown modules", async (t) => {
  const description = JSON.parse(
    await readFile(
      new URL("../building-description/fixtures/valid.json", import.meta.url),
      "utf8",
    ),
  );
  description.facades.s.window_module = "missing_module";
  const directory = await mkdtemp(join(tmpdir(), "vgdev-asset-"));
  t.after(() => rm(directory, { recursive: true }));
  await writeFile(
    join(directory, "description.json"),
    `${JSON.stringify(description, null, 2)}\n`,
  );
  const report = await validateAsset(directory);
  assert.equal(report.ok, false);
  assert.ok(
    report.errors.some((item) => item.code === "UNKNOWN_FACADE_MODULE"),
  );
  assert.ok(report.errors.some((item) => item.code === "ASSET_BUILD_MISSING"));
});

test("validates actual LOD budgets and rejects stale metadata and unverified props", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "vgdev-asset-"));
  t.after(() => rm(directory, { recursive: true }));
  const descriptionPath = join(directory, "description.json");
  await writeFile(
    descriptionPath,
    await readFile(
      new URL("../building-description/fixtures/valid.json", import.meta.url),
    ),
  );
  assert.equal(
    await runCli(["build", descriptionPath, directory], {
      stdout: { write() {} },
      stderr: process.stderr,
    }),
    0,
  );
  const baseline = await validateAsset(directory);
  assert.equal(baseline.ok, true, JSON.stringify(baseline.errors));
  assert.equal(baseline.lods.length, 3);

  await mutateGlb(join(directory, "model.glb"), (gltf) => {
    for (const [level, triangles] of [
      [0, 3001],
      [1, 301],
      [2, baseline.budgets[2].tris + 1],
    ]) {
      const root = gltf.nodes.find((node) => node.name === `LOD${level}`);
      const primitive =
        gltf.meshes[gltf.nodes[root.children[0]].mesh].primitives[0];
      gltf.accessors[primitive.indices].count = triangles * 3;
      if (level > 0) {
        const material = structuredClone(gltf.materials[primitive.material]);
        material.pbrMetallicRoughness.baseColorTexture = { index: 0 };
        const materialIndex = gltf.materials.push(material) - 1;
        const mesh =
          gltf.meshes.push({
            name: "textured_roof",
            primitives: [{ ...primitive, material: materialIndex }],
          }) - 1;
        root.children.push(gltf.nodes.push({ mesh }) - 1);
        delete primitive.attributes.COLOR_0;
      }
    }
  });
  const metadataPath = join(directory, "asset.json");
  const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
  metadata.lot_props.push({ prop: "core:prop/no_silhouette", far: null });
  await writeFile(metadataPath, JSON.stringify(metadata));
  const report = await validateAsset(directory);
  assert.equal(report.ok, false);
  const codes = report.errors.map(({ code }) => code);
  for (const code of [
    "LOD_METADATA_MISMATCH",
    "LOT_PROP_FAR_MISSING",
    "LOD0_TRIANGLE_BUDGET",
    "LOD1_TRIANGLE_BUDGET",
    "LOD1_MESH_BUDGET",
    "LOD1_MATERIAL_BUDGET",
    "LOD1_TEXTURE_BUDGET",
    "LOD1_SURFACE_TEXTURE",
    "LOD2_TRIANGLE_BUDGET",
    "LOD2_MESH_BUDGET",
    "LOD2_MATERIAL_BUDGET",
    "LOD2_TEXTURE_BUDGET",
    "LOD2_VERTEX_COLORS_MISSING",
  ]) {
    assert.ok(codes.includes(code), `${code} missing from ${codes}`);
  }
});
