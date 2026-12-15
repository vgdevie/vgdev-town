import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { validateAsset } from "./validate.mjs";

async function makeAsset(description) {
  const directory = await mkdtemp(join(tmpdir(), "vgdev-asset-"));
  await writeFile(
    join(directory, "description.json"),
    `${JSON.stringify(description, null, 2)}\n`,
  );
  await mkdir(join(directory, "build"));
  await writeFile(join(directory, "build", "model.glb"), "glb");
  await writeFile(join(directory, "build", "albedo.png"), "png");
  await writeFile(join(directory, "build", "emissive.png"), "png");
  return directory;
}

test("reports missing build artifacts and unknown modules", async () => {
  const description = JSON.parse(
    await readFile(
      new URL(
        "../../assets/buildings/school_5x3/description.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  description.facades.s.modules.C = "missing_module";
  const directory = await mkdtemp(join(tmpdir(), "vgdev-asset-"));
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

test("reports LOD triangle and material budgets", async () => {
  const description = JSON.parse(
    await readFile(
      new URL(
        "../../assets/buildings/school_5x3/description.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const directory = await makeAsset(description);
  await writeFile(
    join(directory, "asset.json"),
    JSON.stringify({
      lods: [
        { node: "LOD0", tris: 4000 },
        { node: "LOD1", tris: 400 },
      ],
      lod1_material_count: 3,
    }),
  );
  const report = await validateAsset(directory);
  assert.ok(report.errors.some((item) => item.code === "LOD0_TRIANGLE_BUDGET"));
  assert.ok(report.errors.some((item) => item.code === "LOD1_TRIANGLE_BUDGET"));
  assert.ok(report.errors.some((item) => item.code === "LOD1_MATERIAL_BUDGET"));
});
