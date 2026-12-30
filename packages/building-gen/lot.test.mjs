import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PNG } from "pngjs";
import {
  buildBuildingGeometry,
  buildLotMeshes,
  fillParking,
  parkingSeed,
} from "./index.ts";
import { GAME_CONSTANTS } from "../shared/constants.ts";
import { assetLotProps, roofPropPlacement } from "./lot.ts";
import { PROP_CATALOG } from "../../assets/props/catalog.mts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const palette = new Uint8Array(
  PNG.sync.read(await readFile(resolve(root, "assets/palette/core.png"))).data,
);
const base = JSON.parse(
  await readFile(
    resolve(root, "tools/building-description/fixtures/valid.json"),
    "utf8",
  ),
);
const mpp = GAME_CONSTANTS.grid.metersPerPixel;
const buildGeometry = (description) =>
  buildBuildingGeometry(description, undefined, palette);

test("roof mounts fit the actual concave model outline, not just its bounding box", () => {
  const mass = {
    id: "main",
    rect_px: [0, 0, 64, 64],
    floors: 1,
    floor_height_px: 10,
    roof: { type: "flat" },
  };
  const outline = [
    [0, 0],
    [64, 0],
    [64, 64],
    [40, 64],
    [40, 24],
    [24, 24],
    [24, 64],
    [0, 64],
  ];
  const socket = {
    id: "unit",
    mass: "main",
    on: "roof",
    tags: [],
    prop: { asset: "core:prop/roof_ac_compact", at_px: [12, 40] },
  };
  assert.doesNotThrow(() => roofPropPlacement(socket, mass, 10, outline));
  socket.prop.at_px = [32, 40];
  assert.throws(
    () => roofPropPlacement(socket, mass, 10, outline),
    /fit entirely/,
  );
  socket.prop.at_px = [24, 24];
  assert.throws(
    () => roofPropPlacement(socket, mass, 10, outline),
    /fit entirely/,
  );
  socket.prop = { asset: "core:prop/industrial_smoke_low", at_px: [24, 40] };
  assert.doesNotThrow(() => roofPropPlacement(socket, mass, 10, outline));
  socket.prop.at_px = [32, 40];
  assert.throws(
    () => roofPropPlacement(socket, mass, 10, outline),
    /fit entirely/,
  );
});

test("exports an elevated catalog prop without a lot or additional GLB meshes", async () => {
  const description = JSON.parse(
    await readFile(
      resolve(
        root,
        "tools/building-description/fixtures/decorative-props.json",
      ),
    ),
  );
  delete description.lot;
  const smoke = description.sockets.find(({ id }) => id === "smoke1");
  smoke.prop.height_px = 8;
  const steam = description.sockets.find(({ id }) => id === "steam1");
  steam.prop.height_px = 20;
  const geometry = buildGeometry(description);
  assert.deepEqual(
    geometry.lot.props.find(({ id }) => id === "roof-ac1"),
    {
      id: "roof-ac1",
      asset: "core:prop/roof_ac_compact",
      pos_px: [27, 21, 85],
      heading: "n",
    },
  );
  assert.deepEqual(
    geometry.lot.props.find(({ id }) => id === "roof-smoke1"),
    {
      id: "roof-smoke1",
      asset: "core:prop/industrial_smoke_low",
      pos_px: [32, 29, 103],
      heading: "n",
    },
  );
  assert.deepEqual(
    geometry.lot.props.find(({ id }) => id === "roof-steam1"),
    {
      id: "roof-steam1",
      asset: "core:prop/industrial_steam_low",
      pos_px: [130, 41, 78],
      heading: "n",
    },
  );
  const farProps = assetLotProps(description);
  assert.ok(
    farProps.some(
      ({ prop, far }) =>
        prop === "core:prop/roof_ac_compact" && far === "silhouette",
    ),
  );
  const solar = [
    ["single", [185, 21, 80], "n"],
    ["pair", [199, 21, 80], "e"],
    ["array", [222, 21, 91], "n"],
  ];
  for (const [index, [name, position, heading]] of solar.entries()) {
    const asset = `core:prop/roof_solar_${name}`;
    assert.deepEqual(
      geometry.lot.props.find((prop) => prop.asset === asset),
      {
        id: `roof-solar${index + 1}`,
        asset,
        pos_px: position,
        heading,
      },
    );
    assert.ok(
      farProps.some((prop) => prop.prop === asset && prop.far === "silhouette"),
    );
    const model = PROP_CATALOG.find((prop) => prop.id === asset);
    assert.ok(model);
    assert.equal(model.roof, true);
    assert.ok(new Set(model.lods[1].map((part) => part.color)).size <= 2);
  }
  assert.ok(
    farProps.every(
      ({ prop }) => !/^core:prop\/industrial_(smoke|steam)_/.test(prop),
    ),
  );
  assert.deepEqual(geometry.sockets[0].pos_px, geometry.lot.props[0].pos_px);
  assert.deepEqual(
    geometry.lods,
    buildGeometry({ ...description, sockets: [] }).lods,
  );
});

function lotDescription() {
  const description = structuredClone(base);
  description.colors.asphalt = { palette: 34 };
  description.colors.lawn = { palette: 35 };
  description.footprint_tiles = [2, 1];
  description.lot = {
    ground: "asphalt",
    surfaces: [{ material: "lawn", rect_px: [32, 0, 32, 8] }],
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
  return description;
}

function topArea(mesh) {
  let area = 0;
  for (let index = 0; index < mesh.indices.length; index += 3) {
    const [a, b, c] = [0, 1, 2].map((offset) => {
      const vertex = mesh.indices[index + offset] * 3;
      return [mesh.positions[vertex], mesh.positions[vertex + 2]];
    });
    if (mesh.normals[mesh.indices[index] * 3 + 1] < 0.5) continue;
    area += Math.abs(
      ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2,
    );
  }
  return area / (mpp * mpp);
}

test("paves beneath the building and around its walls without holes", () => {
  const meshes = buildLotMeshes(lotDescription());
  const byName = new Map(meshes.map((mesh) => [mesh.name, mesh]));
  assert.deepEqual(
    [...byName.keys()],
    ["lot_marking", "lot_asphalt", "lot_lawn", "lot_paving"],
  );
  const lawn = topArea(byName.get("lot_lawn"));
  const marking = topArea(byName.get("lot_marking"));
  const asphalt = topArea(byName.get("lot_asphalt"));
  const paving = topArea(byName.get("lot_paving"));
  assert.equal(paving, 36 * 32);
  assert.equal(lawn, 28 * 8);
  // 4 stall separators across 16 px and a back line along 24 px sharing 4 px.
  assert.equal(marking, 4 * 16 + 24 - 4);
  assert.equal(lawn + marking + asphalt + paving, 64 * 32);
  const padHeight = GAME_CONSTANTS.building.lotPadHeightPixels * mpp;
  for (const mesh of meshes) {
    for (let index = 1; index < mesh.positions.length; index += 3) {
      assert.ok(mesh.positions[index] <= padHeight + 1e-6);
    }
  }
});

test("model courtyard stays open inside a concave outline's bounding box", () => {
  const description = lotDescription();
  description.lot = { ground: "lawn", surfaces: [], props: [] };
  const meshes = buildLotMeshes(description, [
    [
      [0, 0],
      [32, 0],
      [32, 8],
      [8, 8],
      [8, 32],
      [0, 32],
    ],
  ]);
  assert.equal(
    topArea(meshes.find((m) => m.name === "lot_paving")),
    36 * 12 + 20 * 12,
  );
  assert.equal(
    meshes.reduce((sum, m) => sum + topArea(m), 0),
    64 * 32,
  );
});

test("reports lot props and adds only two triangles for the LOD2 lot", () => {
  const plain = buildGeometry(base);
  assert.deepEqual(plain.lot, { trees: [], parking: [] });
  const geometry = buildGeometry(lotDescription());
  assert.equal(
    geometry.lods[2].meshes[0].indices.length -
      plain.lods[2].meshes[0].indices.length,
    6,
  );
  assert.deepEqual(geometry.lot.trees, [{ id: "t1", pos_px: [36, 1, 4] }]);
  assert.deepEqual(geometry.lot.parking, [
    {
      id: "p1",
      vehicle_class: "car",
      occupancy: 0.5,
      stalls: [
        { pos_px: [44, 1, 16], heading: "n" },
        { pos_px: [52, 1, 16], heading: "n" },
        { pos_px: [60, 1, 16], heading: "n" },
      ],
    },
  ]);
  // Lot spans 64 px; the gable overhang adds 2 px west of the footprint.
  assert.equal(geometry.size_px[0], 66);
  assert.deepEqual(
    geometry.lods[1].meshes.map((mesh) => mesh.name),
    ["LOD1-facade", "LOD1-surfaces"],
  );
  assert.deepEqual(
    geometry.lods[2].meshes.map((mesh) => mesh.name),
    ["LOD2-box"],
  );
  assert.ok(
    geometry.lods[1].meshes[1].colors,
    "LOD1 surfaces carry palette colors",
  );
  assert.ok(geometry.lods[2].meshes[0].colors, "LOD2 carries vertex colors");
});

test("fills parking deterministically from the seed and occupancy", () => {
  const stalls = Array.from({ length: 200 }, (_, index) => ({
    pos_px: [index, 1, 0],
    heading: "n",
  }));
  const parking = [
    { id: "p1", vehicle_class: "car", occupancy: 0.7, stalls },
    {
      id: "p2",
      vehicle_class: "bus",
      occupancy: 1,
      stalls: stalls.slice(0, 3),
    },
  ];
  const first = fillParking(parking, 42);
  assert.deepEqual(fillParking(parking, 42), first);
  assert.notDeepEqual(fillParking(parking, 43), first);
  const cars = first.filter((vehicle) => vehicle.parking === "p1");
  assert.ok(Math.abs(cars.length / 200 - 0.7) < 0.1, `${cars.length}`);
  assert.deepEqual(
    new Set(cars.map((vehicle) => vehicle.model)),
    new Set(["car_a", "car_hatch", "car_b", "car_wagon", "car_pickup"]),
  );
  assert.deepEqual(
    first.filter((vehicle) => vehicle.parking === "p2").map((v) => v.model),
    ["bus", "bus", "bus"],
  );
  assert.equal(fillParking([{ ...parking[0], occupancy: 0 }], 42).length, 0);
  assert.deepEqual(
    new Set(
      fillParking([{ ...parking[0], vehicle_class: "truck" }], 42).map(
        (vehicle) => vehicle.model,
      ),
    ),
    new Set(["truck", "truck_tent", "truck_container"]),
  );
  assert.equal(parkingSeed(7, 10, -3), parkingSeed(7, 10, -3));
  assert.notEqual(parkingSeed(7, 10, -3), parkingSeed(7, -3, 10));
  assert.notEqual(parkingSeed(7, 10, -3), parkingSeed(8, 10, -3));
});

test("exports catalog props at ground level in the center of the rotated footprint", () => {
  const description = lotDescription();
  description.lot.props = [
    {
      kind: "prop",
      id: "slide",
      asset: "core:prop/playground_slide",
      cell: [4, 0],
      heading: "e",
    },
    { kind: "prop", id: "fern", asset: "core:prop/grass_fern", cell: [7, 0] },
  ];
  assert.deepEqual(buildGeometry(description).lot, {
    trees: [],
    parking: [],
    props: [
      {
        id: "slide",
        asset: "core:prop/playground_slide",
        pos_px: [40, 1, 4],
        heading: "e",
      },
      {
        id: "fern",
        asset: "core:prop/grass_fern",
        pos_px: [60, 1, 4],
        heading: "n",
      },
    ],
  });
});
