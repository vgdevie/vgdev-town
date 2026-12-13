import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  buildBuildingGeometry,
  buildLotMeshes,
  fillParking,
  parkingSeed,
} from "./index.ts";
import { GAME_CONSTANTS } from "../shared/constants.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const base = JSON.parse(
  await readFile(
    resolve(root, "tools/building-description/fixtures/valid.json"),
    "utf8",
  ),
);
const mpp = GAME_CONSTANTS.grid.metersPerPixel;

function lotDescription() {
  const description = structuredClone(base);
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

test("builds the lot pad from surfaces, markings and the mass cut-out", () => {
  const meshes = buildLotMeshes(lotDescription());
  const byName = new Map(meshes.map((mesh) => [mesh.name, mesh]));
  assert.deepEqual(
    [...byName.keys()],
    ["lot_marking", "lot_asphalt", "lot_lawn"],
  );
  const lawn = topArea(byName.get("lot_lawn"));
  const marking = topArea(byName.get("lot_marking"));
  const asphalt = topArea(byName.get("lot_asphalt"));
  assert.equal(lawn, 32 * 8);
  // 4 stall separators across 16 px and a back line along 24 px sharing 4 px.
  assert.equal(marking, 4 * 16 + 24 - 4);
  assert.equal(lawn + marking + asphalt, 32 * 32);
  const padHeight = GAME_CONSTANTS.building.lotPadHeightPixels * mpp;
  for (const mesh of meshes) {
    for (let index = 1; index < mesh.positions.length; index += 3) {
      assert.ok(mesh.positions[index] <= padHeight + 1e-6);
    }
  }
});

test("keeps descriptions without a lot unchanged and reports lot props", () => {
  const plain = buildBuildingGeometry(base);
  assert.deepEqual(plain.lot, { trees: [], parking: [] });
  const geometry = buildBuildingGeometry(lotDescription());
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
  const lod2 = geometry.lods[2].meshes.map((mesh) => mesh.name);
  assert.deepEqual(lod2, ["lod2_box", "lot_asphalt"]);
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
    new Set(["car_a", "car_b"]),
  );
  assert.deepEqual(
    first.filter((vehicle) => vehicle.parking === "p2").map((v) => v.model),
    ["bus", "bus", "bus"],
  );
  assert.equal(fillParking([{ ...parking[0], occupancy: 0 }], 42).length, 0);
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
  assert.deepEqual(buildBuildingGeometry(description).lot, {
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
