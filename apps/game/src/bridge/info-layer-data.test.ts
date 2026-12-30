import { GAME_CONSTANTS } from "@vgdev/shared";
import { expect, it } from "vitest";
import { layerTileColors } from "../render/info-layers/mini-map-field";
import {
  infoLayer,
  ZONE_COLORS,
  ZONE_OCCUPIED_BIT,
} from "../render/info-layers/registry";
import {
  trafficLines,
  trafficSummary,
  trafficValue,
  zoneField,
  zoneSummary,
} from "./info-layer-data";

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const rgb = (color: string) =>
  [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));

it("marks zoned tiles that carry a building", () => {
  const codes = new Uint8Array(side * side);
  codes.set([2, 2], 8);
  const occupancy = new Uint8Array((side * side) / 8);
  occupancy[1] = 0b11;
  const field = zoneField(codes, occupancy);
  expect([...field.slice(8, 10)]).toEqual([
    2 | ZONE_OCCUPIED_BIT,
    2 | ZONE_OCCUPIED_BIT,
  ]);
  // A building outside a zone is not part of the layer.
  occupancy[0] = 1;
  expect(zoneField(codes, occupancy)[0]).toBe(0);
  expect(zoneSummary([field])).toEqual([2, 100]);
  expect(zoneSummary([])).toEqual([0, 0]);
});

it("weighs the traffic speed by vehicles and counts jammed sections", () => {
  expect(
    trafficSummary([
      { id: "a", speedRatio: 1, vehicleCount: 3 },
      { id: "b", speedRatio: 0.2, vehicleCount: 1 },
      { id: "c", speedRatio: 0, vehicleCount: 0 },
    ]),
  ).toEqual([80, 1]);
  expect(trafficSummary([])).toEqual([100, 0]);
  expect(trafficValue(1)).toBe(1);
  expect(trafficValue(0)).toBe(255);
});

it("draws busy and idle lanes and paints them on the mini-map", () => {
  const lines = trafficLines(
    {
      lanes: [
        {
          id: "lane",
          points: [
            { x: 1, y: 3, z: 1 },
            { x: 9, y: 3, z: 1 },
          ],
        },
        {
          id: "idle",
          points: [
            { x: 1, y: 3, z: 9 },
            { x: 9, y: 3, z: 9 },
          ],
        },
      ],
      segments: [{ id: "road", laneIds: ["lane"] }],
    },
    0,
    0,
    new Map([["road", 0]]),
  );
  expect([...lines]).toEqual([1, 3, 1, 9, 3, 1, 255, 1, 3, 9, 9, 3, 9, 1]);
  const traffic = infoLayer("traffic")!;
  const colors = layerTileColors(traffic, {
    cx: 0,
    cz: 0,
    lines: lines.buffer as ArrayBuffer,
  })!;
  expect([...colors.slice(0, 4)]).toEqual([...rgb(traffic.palette[4]), 255]);
  expect(colors[side * 4 * 9 + 3]).toBe(0);
});

it("colors the mini-map by zone code and skips unchanged channels", () => {
  const zones = infoLayer("zones")!;
  const field = new Uint8Array(side * side);
  field[1] = 4 | ZONE_OCCUPIED_BIT;
  const colors = layerTileColors(zones, {
    cx: 0,
    cz: 0,
    field: field.buffer,
  })!;
  expect([...colors.slice(0, 8)]).toEqual([
    0,
    0,
    0,
    0,
    ...rgb(ZONE_COLORS[3]),
    255,
  ]);
  expect(layerTileColors(zones, { cx: 0, cz: 0 })).toBeUndefined();
});
