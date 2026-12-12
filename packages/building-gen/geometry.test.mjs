import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  buildBuildingGeometry,
  encodeGlb,
  glbMeshSummary,
  maximumRoofRise,
  roofRise,
} from "./index.ts";
import { GAME_CONSTANTS } from "../shared/constants.ts";
import { validateBuildingDescription } from "../../tools/building-description/validate.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const source = JSON.parse(
  await readFile(
    resolve(root, "tools/building-description/fixtures/valid.json"),
    "utf8",
  ),
);
const goldens = JSON.parse(
  await readFile(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "fixtures/geometry-goldens.json",
    ),
    "utf8",
  ),
);
const expectedRoofTypes = [
  { type: "flat", material: "roof", parapet_px: 2 },
  { type: "gable", material: "roof", ridge_axis: "x", pitch: "medium" },
  { type: "hip", material: "roof", pitch: "steep" },
  { type: "shed", material: "roof", slope_dir: "n", pitch: "low" },
  { type: "mansard", material: "roof", pitch: "medium" },
  { type: "pyramid", material: "roof", pitch: "steep" },
  {
    type: "sawtooth",
    material: "roof",
    ridge_axis: "x",
    pitch: "medium",
    count: 4,
  },
];

test("builds every supported roof type with deterministic pixel-aligned meshes", async () => {
  for (const roof of expectedRoofTypes) {
    const description = structuredClone(source);
    description.masses[0].roof = roof;
    description.masses[0].shape = "cyl12";
    description.masses[0].setback_px = 2;
    description.facades.s.balconies = {
      module: "balcony",
      floors: [2, 3],
      bays: [1, 2],
    };
    description.facades.s.cornice = "simple";
    description.details.push({
      kind: "awning",
      facade: "s",
      bays: [1],
      floor: 1,
      material: "awning",
    });
    const validation = await validateBuildingDescription(description);
    assert.deepEqual(
      validation.errors,
      [],
      `${roof.type} description is valid`,
    );
    const geometry = buildBuildingGeometry(description);
    assert.deepEqual(
      geometry.lods.map(({ name }) => name),
      ["LOD0", "LOD1", "LOD2"],
    );
    assert.ok(
      geometry.lods[0].meshes.some(({ name }) => name.endsWith("_details")),
    );
    assert.ok(geometry.lods[0].meshes.every((mesh) => mesh.indices.length > 0));
    assert.ok(
      geometry.lods[1].meshes.every(({ name }) => !name.endsWith("_details")),
    );
    for (const mesh of geometry.lods.flatMap(({ meshes }) => meshes)) {
      assert.equal(mesh.positions.length, mesh.normals.length);
      assert.equal(mesh.indices.length % 3, 0);
      assert.ok([...mesh.positions, ...mesh.normals].every(Number.isFinite));
      assert.ok(
        [...mesh.positions].every(
          (value) =>
            Math.abs(
              value / GAME_CONSTANTS.grid.metersPerPixel -
                Math.round(value / GAME_CONSTANTS.grid.metersPerPixel),
            ) < 1e-5,
        ),
      );
      for (let index = 0; index < mesh.normals.length; index += 3) {
        assert.ok(
          Math.abs(Math.hypot(...mesh.normals.slice(index, index + 3)) - 1) <
            1e-5,
        );
      }
    }
    assert.deepEqual(
      Array.from(encodeGlb(geometry)),
      Array.from(encodeGlb(buildBuildingGeometry(description))),
    );
  }
});

test("matches the checked-in GLB geometry goldens for every roof type", () => {
  for (const roof of expectedRoofTypes) {
    const description = structuredClone(source);
    description.masses[0].rect_px = [0, 0, 32, 24];
    description.masses[0].roof = roof;
    description.facades.e.pattern = "W*2";
    const hash = createHash("sha256")
      .update(encodeGlb(buildBuildingGeometry(description)))
      .digest("hex");
    assert.equal(hash, goldens[roof.type], `geometry golden for ${roof.type}`);
  }
});

test("encodes LOD groups in a valid GLB without rendering lower LODs together", () => {
  const geometry = buildBuildingGeometry(source);
  const glb = encodeGlb(geometry);
  const header = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  assert.equal(header.getUint32(0, true), 0x46546c67);
  assert.equal(header.getUint32(4, true), 2);
  assert.equal(header.getUint32(8, true), glb.byteLength);
  const jsonLength = header.getUint32(12, true);
  const json = JSON.parse(
    new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)),
  );
  assert.equal(header.getUint32(16, true), 0x4e4f534a);
  assert.equal(
    json.scenes[json.scene].nodes.length,
    1,
    "only LOD0 is initially visible",
  );
  const summary = glbMeshSummary(glb);
  assert.deepEqual(
    summary.lodNodeIndices.map((index) => summary.nodeNames[index]),
    ["LOD2", "LOD1"],
  );
  assert.ok(summary.meshNames.includes("lod2_box"));
  const binaryHeader = 20 + jsonLength;
  const binaryLength = header.getUint32(binaryHeader, true);
  assert.equal(header.getUint32(binaryHeader + 4, true), 0x004e4942);
  assert.equal(binaryLength, glb.byteLength - binaryHeader - 8);
  assert.equal(json.buffers[0].byteLength, binaryLength);
  for (const bufferView of json.bufferViews) {
    assert.equal(bufferView.byteOffset % 4, 0);
    assert.ok(
      bufferView.byteOffset + bufferView.byteLength <=
        json.buffers[0].byteLength,
    );
  }
  assert.ok(geometry.size_px[0] > 32, "bounds include the roof overhang");
  assert.equal(roofRise("low", 8), 2);
  assert.equal(roofRise("medium", 8), 4);
  assert.equal(roofRise("steep", 8), 8);
  assert.equal(
    maximumRoofRise(
      {
        type: "sawtooth",
        material: "roof",
        ridge_axis: "x",
        pitch: "medium",
        count: 4,
      },
      32,
      32,
    ),
    4,
  );
  for (const mesh of json.meshes) {
    for (const primitive of mesh.primitives) {
      const positions = json.accessors[primitive.attributes.POSITION];
      const indices = json.accessors[primitive.indices];
      const indexView = json.bufferViews[indices.bufferView];
      const indexStart = binaryHeader + 8 + indexView.byteOffset;
      for (let offset = 0; offset < indices.count * 4; offset += 4) {
        assert.ok(
          header.getUint32(indexStart + offset, true) < positions.count,
        );
      }
    }
  }
  const lod0Node = json.nodes[json.scenes[json.scene].nodes[0]];
  assert.deepEqual(lod0Node.extras.size_px, geometry.size_px);
  const lod2 = geometry.lods[2].meshes[0];
  const lod2Xs = lod2.positions.filter((_, index) => index % 3 === 0);
  const lod2Ys = lod2.positions.filter((_, index) => index % 3 === 1);
  const lod2Zs = lod2.positions.filter((_, index) => index % 3 === 2);
  assert.deepEqual(
    [
      Math.round(
        (Math.max(...lod2Xs) - Math.min(...lod2Xs)) /
          GAME_CONSTANTS.grid.metersPerPixel,
      ),
      Math.round(Math.max(...lod2Ys) / GAME_CONSTANTS.grid.metersPerPixel),
      Math.round(
        (Math.max(...lod2Zs) - Math.min(...lod2Zs)) /
          GAME_CONSTANTS.grid.metersPerPixel,
      ),
    ],
    geometry.size_px,
    "LOD2 box covers the full generated bounds",
  );
  assert.deepEqual(
    lod0Node.extras.sockets.map(({ id }) => id),
    ["roof_ac"],
  );
});

test("slope direction identifies the low edge of a shed roof", () => {
  const description = structuredClone(source);
  description.masses[0].roof = {
    type: "shed",
    material: "roof",
    slope_dir: "n",
    pitch: "steep",
  };
  const roof = buildBuildingGeometry(description).lods[0].meshes.find(
    ({ name }) => name.endsWith("_roof"),
  );
  assert.ok(roof);
  const maxY = Math.max(
    ...roof.positions.filter((_, index) => index % 3 === 1),
  );
  const highZS = [];
  for (let index = 0; index < roof.positions.length; index += 3) {
    if (Math.abs(roof.positions[index + 1] - maxY) < 1e-6) {
      highZS.push(roof.positions[index + 2]);
    }
  }
  assert.ok(highZS.length > 0);
  assert.ok(highZS.every((z) => Math.abs(z) < 1e-6));
});
