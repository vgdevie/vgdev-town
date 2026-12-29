import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PNG } from "pngjs";
import { runCli } from "./cli.mjs";
import {
  decodeGrayscalePng,
  decodeIndexedPng,
  encodeIndexedPng,
} from "./indexed-png.mjs";
import {
  validateBuildingDescription,
  validateLod1MaterialBudget,
} from "./validate.mjs";
import {
  glbLodMetrics,
  glbMeshSummary,
} from "../../packages/building-gen/glb.ts";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fixtures = resolve(root, "tools/building-description/fixtures");
const validDescription = JSON.parse(
  await readFile(resolve(fixtures, "valid.json"), "utf8"),
);
const invalidCases = JSON.parse(
  await readFile(resolve(fixtures, "invalid-cases.json"), "utf8"),
);

function setPointer(object, path, value) {
  const keys = path
    .slice(1)
    .split("/")
    .map((key) => key.replace(/~1/g, "/").replace(/~0/g, "~"));
  const key = keys.pop();
  const target = keys.reduce((current, part) => current[part], object);
  target[key] = value;
}

function deletePointer(object, path) {
  const keys = path.slice(1).split("/");
  const key = keys.pop();
  const target = keys.reduce((current, part) => current[part], object);
  delete target[key];
}

function applyCase(base, fixture) {
  const description = structuredClone(base);
  if (fixture.op === "set")
    setPointer(description, fixture.path, fixture.value);
  if (fixture.op === "delete") deletePointer(description, fixture.path);
  if (fixture.op === "set-long-string") {
    setPointer(description, fixture.path, "x".repeat(fixture.length));
  }
  if (fixture.op === "append") {
    const array = fixture.path
      .slice(1)
      .split("/")
      .reduce((current, part) => current[part], description);
    array.push(fixture.value);
  }
  if (fixture.op === "set-many") {
    for (const [path, value] of Object.entries(fixture.values)) {
      if (value === null) deletePointer(description, path);
      else setPointer(description, path, value);
    }
  }
  return description;
}

function allIssues(validation) {
  return [...validation.errors, ...validation.warnings];
}

test("model geometry replaces procedural masses, facades and details", async () => {
  const { masses, facades, details, ...manifest } = validDescription;
  const model = {
    ...manifest,
    colors: {},
    geometry: { source: "model", model: "input/visual.glb" },
  };
  assert.deepEqual((await validateBuildingDescription(model)).errors, []);
  const { errors } = await validateBuildingDescription({
    ...model,
    masses,
    facades,
    details,
  });
  assert.deepEqual(
    errors.map(({ path, code }) => [path, code]),
    [
      ["/masses", "GEOMETRY_SOURCE_CONFLICT"],
      ["/facades", "GEOMETRY_SOURCE_CONFLICT"],
      ["/details", "GEOMETRY_SOURCE_CONFLICT"],
    ],
  );
});

test("only filler descriptions may consist of the lot alone", async () => {
  const filler = JSON.parse(
    await readFile(
      resolve(
        root,
        "assets/buildings/filler_residential_garden/description.json",
      ),
      "utf8",
    ),
  );
  assert.deepEqual((await validateBuildingDescription(filler)).errors, []);
  const building = { ...filler, id: "core:building/garden" };
  assert.notDeepEqual((await validateBuildingDescription(building)).errors, []);
  const { lot, ...empty } = filler;
  assert.notDeepEqual((await validateBuildingDescription(empty)).errors, []);
});

test("building descriptions accept a 20×20 footprint but reject larger sides", async () => {
  const validate = (footprint_tiles) =>
    validateBuildingDescription({ ...validDescription, footprint_tiles });
  assert.deepEqual((await validate([20, 20])).errors, []);
  const { errors } = await validate([20, 21]);
  assert.deepEqual(
    errors.map(({ code, path }) => [code, path]),
    [["INVALID_FOOTPRINT", "/footprint_tiles"]],
  );
});

test("validates LOD1 mesh groups against the two-material budget", () => {
  assert.deepEqual(
    validateLod1MaterialBudget([
      { name: "LOD1-facade" },
      { name: "LOD1-surfaces" },
    ]),
    [],
  );
  assert.deepEqual(validateLod1MaterialBudget([{ name: "mass_main_walls" }]), [
    {
      code: "LOD1_MATERIAL_BUDGET",
      path: "/lods/LOD1/meshes/0",
      message: 'mesh "mass_main_walls" has no supported LOD1 material group',
    },
  ]);
  assert.deepEqual(
    validateLod1MaterialBudget([
      { name: "LOD1-facade" },
      { name: "LOD1-surfaces" },
      { name: "LOD1-surfaces" },
    ]),
    [
      {
        code: "LOD1_MATERIAL_BUDGET",
        path: "/lods/LOD1/meshes",
        message: "LOD1 has 3 meshes; maximum is 2",
      },
    ],
  );
  assert.deepEqual(validateLod1MaterialBudget([]), [
    {
      code: "LOD1_MATERIAL_BUDGET",
      path: "/lods/LOD1",
      message: "LOD1 must contain at least one mesh.",
    },
  ]);
});

test("validates catalog ids and rotated prop bounds against the lot, masses and parking", async () => {
  const base = structuredClone(validDescription);
  base.footprint_tiles = [2, 1];
  const prop = {
    kind: "prop",
    id: "swings",
    asset: "core:prop/playground_swings",
    cell: [7, 2],
    heading: "e",
  };
  base.lot = {
    ground: "brick_red",
    surfaces: [],
    props: [
      {
        kind: "parking",
        id: "p1",
        cells: [4, 0, 3, 2],
        vehicle_class: "car",
        aisle: "s",
      },
      prop,
    ],
  };
  assert.deepEqual((await validateBuildingDescription(base)).errors, []);
  const invalid = [
    [{ asset: "core:prop/unknown" }, "asset", /unknown prop asset/u],
    [{ heading: "n" }, "cell", /inside footprint/u],
    [{ cell: [6, 1] }, "cell", /overlaps lot prop "p1"/u],
    [{ cell: [3, 2] }, "cell", /overlaps mass "main"/u],
  ];
  for (const [overrides, field, message] of invalid) {
    base.lot.props[1] = { ...prop, ...overrides };
    const { errors } = await validateBuildingDescription(base);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].code, "INVALID_LOT");
    assert.equal(errors[0].path, `/lot/props/1/${field}`);
    assert.match(errors[0].message, message);
  }
});

test("validates mounted roof props against the roof and neighboring mounts", async () => {
  const showcase = JSON.parse(
    await readFile(resolve(fixtures, "decorative-props.json")),
  );
  delete showcase.lot;
  assert.deepEqual((await validateBuildingDescription(showcase)).errors, []);
  for (const [changes, message] of [
    [{ prop: { asset: "core:prop/not_in_catalog" } }, /roof prop/],
    [{ on: "ground" }, /flat rectangular roof/],
    [
      { prop: { ...showcase.sockets[0].prop, at_px: [16, 85] } },
      /fit entirely/,
    ],
    [{ prop: { ...showcase.sockets[0].prop, at_px: [44, 85] } }, /overlaps/],
  ]) {
    const description = structuredClone(showcase);
    Object.assign(description.sockets[0], changes);
    const { errors } = await validateBuildingDescription(description);
    assert.ok(
      errors.some(
        ({ code, message: error }) =>
          code === "INVALID_SOCKET" && message.test(error),
      ),
    );
  }
});

test("accepts the valid description fixture with no warnings", async () => {
  const result = await validateBuildingDescription(validDescription);
  assert.deepEqual(result, { errors: [], warnings: [] });
});

test("validates recessed ground-floor pilaster dimensions and color references", async () => {
  const description = structuredClone(validDescription);
  description.colors.pilaster_white = { palette: 127 };
  description.facades.s.ground_floor = {
    ...description.facades.s.ground_floor,
    recess_px: 2,
    belt_height_px: 2,
    pilasters: {
      material: "pilaster_white",
      width_px: 2,
      projection_px: 2,
      spacing_px: 8,
    },
  };
  assert.deepEqual(await validateBuildingDescription(description), {
    errors: [],
    warnings: [],
  });

  description.facades.s.ground_floor.pilasters.width_px = 8;
  assert.ok(
    (await validateBuildingDescription(description)).errors.some(
      ({ path }) => path === "/facades/s/ground_floor/pilasters/width_px",
    ),
  );

  description.facades.s.ground_floor.pilasters.width_px = 2;
  description.facades.s.ground_floor.pilasters.material = "missing_white";
  assert.ok(
    (await validateBuildingDescription(description)).errors.some(
      ({ code, path }) =>
        code === "INVALID_COLOR_REFERENCE" &&
        path === "/facades/s/ground_floor/pilasters/material",
    ),
  );
});

test("accepts descriptions with missing or arbitrary source metadata", async () => {
  for (const source of [
    undefined,
    { type: "unknown", rights: "unknown" },
    "not-source-data",
  ]) {
    const withoutSource = structuredClone(validDescription);
    delete withoutSource.source;
    const result = await validateBuildingDescription({
      ...withoutSource,
      ...(source === undefined ? {} : { source }),
    });
    assert.deepEqual(result, { errors: [], warnings: [] });
  }
});

test("requires at least one pixel across the ridge per sawtooth", async () => {
  const description = structuredClone(validDescription);
  const [mass] = description.masses;
  mass.rect_px = [0, 0, 8, 12];
  description.facades.s = {
    material: "brick_red",
    bay_width_px: 8,
    pattern: "W",
  };
  description.facades.e = { ...description.facades.s };
  description.details = [];
  mass.roof = {
    type: "sawtooth",
    material: "roof_tile_red",
    ridge_axis: "x",
    pitch: "medium",
    count: 12,
  };
  assert.deepEqual((await validateBuildingDescription(description)).errors, []);

  mass.roof.ridge_axis = "z";
  assert.deepEqual((await validateBuildingDescription(description)).errors, [
    {
      code: "INVALID_ROOF",
      path: "/masses/0/roof/count",
      message:
        "sawtooth count (12) exceeds the span across the ridge axis (8 px); each tooth requires at least 1 px",
    },
  ]);
  mass.roof.count = 8;
  assert.deepEqual((await validateBuildingDescription(description)).errors, []);
});

test("validates lot surfaces, trees and parking stalls", async () => {
  const base = structuredClone(validDescription);
  base.footprint_tiles = [2, 1];
  base.colors.lawn = { palette: 10 };
  base.colors.asphalt = { palette: 50 };
  base.lot = {
    ground: "asphalt",
    surfaces: [{ material: "lawn", rect_px: [32, 24, 32, 8] }],
    props: [
      { kind: "tree", id: "t1", cell: [4, 0] },
      {
        kind: "parking",
        id: "p1",
        cells: [5, 1, 3, 2],
        vehicle_class: "car",
        aisle: "s",
        occupancy: 0.5,
      },
    ],
  };
  assert.deepEqual(await validateBuildingDescription(base), {
    errors: [],
    warnings: [],
  });
  const cases = [
    ["/lot/ground", "gravel", "/lot/ground"],
    ["/lot/surfaces/0/rect_px", [40, 0, 32, 8], "/lot/surfaces/0/rect_px"],
    ["/lot/props/0/cell", [3, 0], "/lot/props/0/cell"],
    ["/lot/props/0/cell", [8, 0], "/lot/props/0/cell"],
    ["/lot/props/1/id", "t1", "/lot/props/1/id"],
    ["/lot/props/1/cells", [4, 0, 3, 2], "/lot/props/1/cells"],
    ["/lot/props/1/cells", [5, 1, 3, 3], "/lot/props/1/cells"],
    ["/lot/props/1/aisle", "e", "/lot/props/1/cells"],
    ["/lot/props/1/vehicle_class", "truck", "/lot/props/1/cells"],
    ["/lot/props/1/vehicle_class", "tram", "/lot/props/1"],
    ["/lot/props/1/occupancy", 1.5, "/lot/props/1"],
  ];
  for (const [path, value, issuePath] of cases) {
    const description = structuredClone(base);
    setPointer(description, path, value);
    const { errors } = await validateBuildingDescription(description);
    assert.ok(
      errors.some(
        (issue) => issue.code === "INVALID_LOT" && issue.path === issuePath,
      ),
      `${path}=${JSON.stringify(value)}: ${JSON.stringify(errors)}`,
    );
  }
});

test("requires parking to reach the footprint edge from its aisle side over asphalt", async () => {
  const base = structuredClone(validDescription);
  base.footprint_tiles = [3, 3];
  base.colors.lawn = { palette: 10 };
  base.colors.asphalt = { palette: 50 };
  base.lot = {
    ground: "lawn",
    surfaces: [],
    props: [
      {
        kind: "parking",
        id: "p1",
        cells: [4, 2, 4, 2],
        vehicle_class: "car",
        aisle: "s",
      },
    ],
  };
  const lotErrors = async (lot) => {
    const description = structuredClone(base);
    Object.assign(description.lot, lot);
    const { errors } = await validateBuildingDescription(description);
    return errors.filter((issue) => issue.code === "INVALID_LOT");
  };
  const atEdge = { ...base.lot.props[0], cells: [4, 0, 4, 2] };
  assert.deepEqual(await lotErrors({ props: [atEdge] }), []);
  assert.deepEqual(
    await lotErrors({
      surfaces: [
        { material: "asphalt", rect_px: [32, 8, 32, 8] },
        { material: "asphalt", rect_px: [56, 0, 8, 8] },
      ],
    }),
    [],
  );
  const cases = [
    [{}, /must touch the footprint edge on its aisle side "s"/u],
    [
      { surfaces: [{ material: "asphalt", rect_px: [32, 8, 32, 8] }] },
      /has no asphalt driveway to the footprint edge/u,
    ],
    [
      {
        surfaces: [{ material: "asphalt", rect_px: [32, 0, 32, 16] }],
        props: [base.lot.props[0], { kind: "tree", id: "t1", cell: [5, 1] }],
      },
      /must touch the footprint edge/u,
    ],
  ];
  for (const [lot, message] of cases) {
    const errors = await lotErrors(lot);
    assert.equal(errors.length, 1, JSON.stringify(errors));
    assert.equal(errors[0].path, "/lot/props/0/cells");
    assert.match(errors[0].message, message);
  }
});

test("rejects every invalid description fixture with its stable code", async () => {
  for (const fixture of invalidCases) {
    const result = await validateBuildingDescription(
      applyCase(validDescription, fixture),
    );
    assert.ok(
      allIssues(result).some((issue) => issue.code === fixture.code),
      `${fixture.name}: expected ${fixture.code}; got ${JSON.stringify(allIssues(result))}`,
    );
  }
});

test("allows x_ extensions and warns for unknown confidence paths", async () => {
  const description = structuredClone(validDescription);
  description.x_mod = { data: true };
  description.masses[0].x_builder = "fixture";
  description.confidence["roof.type"] = 0.8;
  const result = await validateBuildingDescription(description);
  assert.deepEqual(result.errors, []);
  assert.ok(
    result.warnings.some(
      (warning) =>
        warning.code === "CONFIDENCE_PATH_MISSING" &&
        warning.path === "/confidence/roof.type",
    ),
  );
});

test("warns for confidence below the gallery threshold", async () => {
  const description = structuredClone(validDescription);
  description.confidence["facades.e"] = 0.4;
  const result = await validateBuildingDescription(description);
  assert.ok(
    result.warnings.some((warning) => warning.code === "LOW_CONFIDENCE"),
  );
});

test("checks evidence schema, sample references, and image hashes", async (t) => {
  const assetDirectory = await mkdtemp(resolve(tmpdir(), "building-evidence-"));
  t.after(() => rm(assetDirectory, { recursive: true, force: true }));
  const description = structuredClone(validDescription);
  description.colors.brick_red = { sample: "s1" };
  const evidence = {
    schema: "building-evidence/1",
    images: {
      front: { path: "front.png", sha256: "0".repeat(64) },
    },
    samples: {
      s1: { image: "front", px: [0, 0], radius: 0, rgb: [10, 20, 30] },
    },
  };
  await writeFile(resolve(assetDirectory, "front.png"), "not an image");

  const hashMismatch = await validateBuildingDescription(description, {
    evidence,
    assetDirectory,
  });
  assert.ok(
    hashMismatch.errors.some((issue) => issue.code === "IMAGE_HASH_MISMATCH"),
  );

  evidence.images.front.path = "../outside.png";
  const invalidPath = await validateBuildingDescription(description, {
    evidence,
    assetDirectory,
  });
  assert.ok(
    invalidPath.errors.some((issue) => issue.code === "INVALID_EVIDENCE"),
  );

  evidence.images.front.path = "front.png";
  evidence.samples.s1.image = "missing";
  const missingImage = await validateBuildingDescription(description, {
    evidence,
    assetDirectory,
  });
  assert.ok(
    missingImage.errors.some((issue) => issue.code === "INVALID_EVIDENCE"),
  );
});

test("validates sampled colors against the available image", async (t) => {
  const assetDirectory = await mkdtemp(resolve(tmpdir(), "building-evidence-"));
  t.after(() => rm(assetDirectory, { recursive: true, force: true }));
  await mkdir(resolve(assetDirectory, "refs"));
  const data = Buffer.alloc(5 * 5 * 4);
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = 120;
    data[offset + 1] = 60;
    data[offset + 2] = 30;
    data[offset + 3] = 255;
  }
  const imageBytes = PNG.sync.write({ width: 5, height: 5, data });
  await writeFile(resolve(assetDirectory, "refs/color.png"), imageBytes);
  const description = structuredClone(validDescription);
  description.colors.brick_red = { sample: "s1" };
  const evidence = {
    schema: "building-evidence/1",
    images: {
      front: {
        path: "refs/color.png",
        sha256: createHash("sha256").update(imageBytes).digest("hex"),
      },
    },
    samples: {
      s1: { image: "front", px: [2, 2], radius: 2, rgb: [120, 60, 30] },
    },
  };
  const result = await validateBuildingDescription(description, {
    evidence,
    assetDirectory,
  });
  assert.deepEqual(result, { errors: [], warnings: [] });

  evidence.samples.s1.rgb = [130, 60, 30];
  const mismatch = await validateBuildingDescription(description, {
    evidence,
    assetDirectory,
  });
  assert.ok(
    mismatch.errors.some((issue) => issue.code === "COLOR_SAMPLE_MISMATCH"),
  );
});

test("warns when a referenced image is not available", async (t) => {
  const assetDirectory = await mkdtemp(resolve(tmpdir(), "building-evidence-"));
  t.after(() => rm(assetDirectory, { recursive: true, force: true }));
  const description = structuredClone(validDescription);
  description.colors.brick_red = { sample: "s1" };
  const evidence = {
    schema: "building-evidence/1",
    images: {
      front: { path: "missing.png", sha256: "0".repeat(64) },
    },
    samples: {
      s1: { image: "front", px: [0, 0], radius: 0, rgb: [1, 2, 3] },
    },
  };
  const result = await validateBuildingDescription(description, {
    evidence,
    assetDirectory,
  });
  assert.deepEqual(result.errors, []);
  assert.ok(
    result.warnings.some((issue) => issue.code === "IMAGE_UNAVAILABLE"),
  );
});

test("CLI emits deterministic JSON and uses the documented exit codes", async (t) => {
  const directory = await mkdtemp(resolve(tmpdir(), "building-cli-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const descriptionPath = "tools/building-description/fixtures/valid.json";
  const stdout = {
    value: "",
    write(value) {
      this.value += value;
    },
  };
  const stderr = {
    value: "",
    write(value) {
      this.value += value;
    },
  };
  const code = await runCli(
    ["validate-description", descriptionPath, "--json"],
    { stdout, stderr },
  );
  assert.equal(code, 0);
  assert.equal(stderr.value, "");
  assert.equal(
    stdout.value,
    `${JSON.stringify(
      [{ file: descriptionPath, ok: true, errors: [], warnings: [] }],
      null,
      2,
    )}\n`,
  );
  stdout.value = "";
  const invalidPath = resolve(directory, "invalid.json");
  await writeFile(invalidPath, JSON.stringify({ schema: "invalid" }));
  const invalidCode = await runCli(
    ["validate-description", invalidPath, "--json"],
    { stdout, stderr },
  );
  assert.equal(invalidCode, 1);
  stdout.value = "";
  const secondCode = await runCli(
    [
      "validate-description",
      resolve(root, "missing-description.json"),
      "--json",
    ],
    { stdout, stderr },
  );
  assert.equal(secondCode, 2);
  const failed = JSON.parse(stdout.value);
  assert.equal(failed[0].errors[0].code, "FILE_READ_ERROR");
});

test("building CLI writes a GLB from a validated description", async (t) => {
  const assetDirectory = await mkdtemp(resolve(tmpdir(), "building-build-"));
  t.after(() => rm(assetDirectory, { recursive: true, force: true }));
  const outputDirectory = resolve(assetDirectory, "build");
  let stdout = "";
  let stderr = "";
  const exitCode = await runCli(
    ["build", resolve(fixtures, "valid.json"), outputDirectory],
    {
      stdout: { write: (text) => (stdout += text) },
      stderr: { write: (text) => (stderr += text) },
    },
  );
  assert.equal(exitCode, 0, stderr);
  const outputPath = resolve(outputDirectory, "model.glb");
  assert.equal(stdout.trim(), outputPath);
  const glb = new Uint8Array(await readFile(outputPath));
  const summary = glbMeshSummary(glb);
  assert.ok(summary.meshNames.includes("LOD2-box"));
  assert.ok(summary.meshNames.includes("LOD1-facade"));
  assert.ok(summary.meshNames.includes("LOD1-surfaces"));
  assert.ok(summary.nodeNames.includes("LOD0"));
  const glbView = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLength = glbView.getUint32(12, true);
  const glbJson = JSON.parse(
    new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)),
  );
  const facadeMesh = glbJson.meshes.find(({ name }) => name.endsWith("_walls"));
  assert.ok(facadeMesh, "GLB includes facade wall geometry");
  assert.ok(
    facadeMesh.primitives[0].attributes.TEXCOORD_0 !== undefined,
    "facade geometry has atlas UVs",
  );
  assert.equal(
    glbJson.accessors[facadeMesh.primitives[0].attributes.TEXCOORD_0].count,
    glbJson.accessors[facadeMesh.primitives[0].attributes.POSITION].count,
    "each facade vertex has one UV coordinate",
  );
  const lod1Facade = glbJson.meshes.find(({ name }) => name === "LOD1-facade");
  assert.ok(lod1Facade?.primitives[0].attributes.TEXCOORD_0 !== undefined);
  const lod2Box = glbJson.meshes.find(({ name }) => name === "LOD2-box");
  assert.ok(lod2Box?.primitives[0].attributes.COLOR_0 !== undefined);
  const atlas = decodeIndexedPng(
    await readFile(resolve(outputDirectory, "albedo.png")),
  );
  assert.equal(atlas.palette.length, 3 * GAME_CONSTANTS.palette.coreColorCount);
  assert.ok(
    atlas.pixels.every(
      (index) => index < GAME_CONSTANTS.palette.coreColorCount,
    ),
  );
  const lod1FacadeImage = decodeIndexedPng(
    await readFile(resolve(outputDirectory, "lod1_facade.png")),
  );
  assert.ok(lod1FacadeImage.width <= atlas.width / 4);
  assert.ok(lod1FacadeImage.height <= atlas.height / 4);
  assert.ok(
    lod1FacadeImage.pixels.every(
      (index) => index < GAME_CONSTANTS.palette.coreColorCount,
    ),
  );
  const emissive = decodeGrayscalePng(
    await readFile(resolve(outputDirectory, "emissive.png")),
  );
  assert.equal(emissive.width, atlas.width);
  assert.equal(emissive.height, atlas.height);
  const atlasMetadata = JSON.parse(
    await readFile(resolve(outputDirectory, "facade_atlas.json"), "utf8"),
  );
  assert.equal(atlasMetadata.schema, "facade-atlas/1");
  assert.deepEqual(
    atlasMetadata.regions.map(({ facade }) => facade),
    ["n", "e", "s", "w"],
  );
  const assetMetadata = JSON.parse(
    await readFile(resolve(outputDirectory, "asset.json"), "utf8"),
  );
  assert.deepEqual(
    assetMetadata.lods,
    glbLodMetrics(glb, {
      LOD0: {
        albedo: [atlas.width, atlas.height],
        emissive: [atlas.width, atlas.height],
      },
      LOD1: {
        facade: [lod1FacadeImage.width, lod1FacadeImage.height],
      },
      LOD2: {},
    }),
  );
});

test("validates sized pattern tokens, mass facades and roof units", async () => {
  const base = structuredClone(validDescription);
  base.details = [];
  const [mass] = base.masses;
  mass.roof = { type: "flat", material: "roof_tile_red", parapet_px: 2 };
  mass.facades = {
    s: {
      material: "brick_red",
      bay_width_px: 8,
      pattern: "B@4 C*3 B@4",
      modules: { C: "win_curtain_glass" },
    },
    n: { copy_of: "s" },
  };
  base.details = [
    { kind: "roof_unit", mass: "main", rect_px: [4, 4, 8, 6], height_px: 3 },
    {
      kind: "awning",
      mass: "main",
      facade: "s",
      bays: [2, 3],
      floor: 1,
      material: "awning_simple",
    },
  ];
  assert.deepEqual(await validateBuildingDescription(base), {
    errors: [],
    warnings: [],
  });

  const cases = [
    ["/masses/0/facades/s/pattern", "B@4 X*3 B@4", "INVALID_PATTERN"],
    ["/masses/0/facades/s/pattern", "B@4 C*2 B@4", "FACADE_LENGTH_MISMATCH"],
    ["/masses/0/facades/s/pattern", "B@4 C*3 B@8", "FACADE_LENGTH_MISMATCH"],
    ["/masses/0/facades/n", { copy_of: "w" }, "INVALID_FACADE_REFERENCE"],
    ["/details/0/rect_px", [28, 4, 8, 6], "INVALID_DETAIL"],
    ["/details/0/mass", "missing", "INVALID_DETAIL"],
    ["/details/1/bays", [5, 6], "INVALID_DETAIL"],
  ];
  for (const [path, value, code] of cases) {
    const description = structuredClone(base);
    setPointer(description, path, value);
    const { errors } = await validateBuildingDescription(description);
    assert.ok(
      errors.some((issue) => issue.code === code),
      `${path}=${JSON.stringify(value)}: ${JSON.stringify(errors)}`,
    );
  }
  const gable = structuredClone(base);
  gable.masses[0].roof = validDescription.masses[0].roof;
  assert.ok(
    (await validateBuildingDescription(gable)).errors.some(
      (issue) =>
        issue.code === "INVALID_DETAIL" && issue.path === "/details/0/mass",
    ),
  );
});

test("validates a baked mass facade alongside modular building facades", async (t) => {
  const assetDirectory = await mkdtemp(resolve(tmpdir(), "baked-facade-"));
  t.after(() => rm(assetDirectory, { recursive: true, force: true }));
  await mkdir(resolve(assetDirectory, "input"), { recursive: true });
  await writeFile(
    resolve(assetDirectory, "input", "visual.glb"),
    "checked model",
  );

  const mixed = structuredClone(validDescription);
  mixed.details = [];
  mixed.masses[0].facades = { s: { source: "baked" } };
  assert.deepEqual(
    await validateBuildingDescription(mixed, { assetDirectory }),
    { errors: [], warnings: [] },
  );

  const withoutVisual = await validateBuildingDescription(mixed);
  assert.ok(
    withoutVisual.errors.some(
      ({ code }) => code === "INVALID_FACADE_REFERENCE",
    ),
  );
  const withPattern = structuredClone(mixed);
  withPattern.masses[0].facades.s.pattern = "W*3";
  assert.ok(
    (await validateBuildingDescription(withPattern, { assetDirectory })).errors
      .length > 0,
  );
  const copied = structuredClone(mixed);
  copied.masses[0].facades.n = { copy_of: "s" };
  assert.ok(
    (await validateBuildingDescription(copied, { assetDirectory })).errors.some(
      ({ code }) => code === "INVALID_FACADE_REFERENCE",
    ),
  );
});

test("building CLI loads baked facade pixels into the shared atlas", async (t) => {
  const assetDirectory = await mkdtemp(resolve(tmpdir(), "building-baked-"));
  t.after(() => rm(assetDirectory, { recursive: true, force: true }));
  const inputDirectory = resolve(assetDirectory, "input");
  const bakedDirectory = resolve(inputDirectory, "baked-facades");
  await mkdir(resolve(bakedDirectory, "facades"), { recursive: true });
  await writeFile(resolve(inputDirectory, "visual.glb"), "checked model");

  const mixed = structuredClone(validDescription);
  mixed.details = [];
  mixed.masses[0].facades = { s: { source: "baked" } };
  const height =
    mixed.masses[0].ground_floor_height_px +
    (mixed.masses[0].floors - 1) * mixed.masses[0].floor_height_px;
  const sourceIndex = 42;
  const palette = PNG.sync.read(
    await readFile(resolve(root, "assets", "palette", "core.png")),
  );
  await writeFile(
    resolve(bakedDirectory, "facades", "main_s.png"),
    encodeIndexedPng(
      32,
      height,
      new Uint8Array(32 * height).fill(sourceIndex),
      new Uint8Array(palette.data),
    ),
  );
  await writeFile(
    resolve(bakedDirectory, "facades.json"),
    JSON.stringify({
      schema: "baked-facades/1",
      facades: [
        {
          mass: "main",
          side: "s",
          file: "facades/main_s.png",
          width_px: 32,
          height_px: height,
        },
      ],
    }),
  );
  const descriptionPath = resolve(assetDirectory, "description.json");
  await writeFile(descriptionPath, JSON.stringify(mixed));

  let stderr = "";
  const outputDirectory = resolve(assetDirectory, "build");
  assert.equal(
    await runCli(["build", descriptionPath, outputDirectory], {
      stdout: { write() {} },
      stderr: { write: (text) => (stderr += text) },
    }),
    0,
    stderr,
  );
  const atlas = decodeIndexedPng(
    await readFile(resolve(outputDirectory, "albedo.png")),
  );
  const metadata = JSON.parse(
    await readFile(resolve(outputDirectory, "facade_atlas.json"), "utf8"),
  );
  const south = metadata.regions.find(({ facade }) => facade === "s");
  assert.equal(atlas.pixels[south.y * atlas.width + south.x], sourceIndex);
});
