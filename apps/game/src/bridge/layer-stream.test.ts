import {
  GAME_CONSTANTS,
  isLayerCommand,
  isLayerDataMessage,
  type LayerDataMessage,
} from "@vgdev/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ZONE_OCCUPIED_BIT } from "../render/info-layers/registry";
import type { SegmentSpeed } from "./info-layer-data";
import { LayerStream } from "./layer-stream";

const { updateMs, debugPhaseMs } = GAME_CONSTANTS.infoLayers;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const resident = new Set(["0,0"]);
  const messages: LayerDataMessage[] = [];
  const clock = { now: 0 };
  const buildings = vi.fn(async () => [{ originX: 1, originZ: 2 }]);
  const lanes = vi.fn(() => ({
    lanes: [
      {
        id: "lane",
        points: [
          { x: 1, y: 5, z: 1 },
          { x: 9, y: 9, z: 1 },
        ],
      },
    ],
    segments: [{ id: "road", laneIds: ["lane"] }],
  }));
  const zoneFields = new Map<string, Uint8Array>();
  const zones = vi.fn(
    (cx: number, cz: number) =>
      zoneFields.get(`${cx},${cz}`)?.slice() ??
      new Uint8Array(GAME_CONSTANTS.grid.tilesPerChunkEdge ** 2),
  );
  const zoned: [number, number][] = [];
  const traffic: { speeds?: SegmentSpeed[] } = {};
  const stream = new LayerStream(
    {
      worldId: () => 7,
      residentChunks: () => resident,
      buildings,
      lanes,
      zones,
      zonedChunks: () => zoned,
      congestion: () => traffic.speeds,
      post: (message) => messages.push(message),
      onError: (error) => {
        throw error;
      },
    },
    () => clock.now,
  );
  const tick = (ms: number = updateMs) => vi.advanceTimersByTimeAsync(ms);
  return {
    stream,
    resident,
    messages,
    clock,
    buildings,
    lanes,
    zones,
    zoneFields,
    zoned,
    traffic,
    tick,
  };
}

it("sends zone fields and totals of the city, and again after a change", async () => {
  const { stream, messages, zones, zoneFields, zoned, clock, tick } = setup();
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const field = new Uint8Array(side ** 2);
  field[0] = 1;
  field[2 * side + 1] = 4 | ZONE_OCCUPIED_BIT;
  // A zoned chunk far from the view counts in the city totals.
  zoneFields.set("0,0", field);
  zoneFields.set("5,5", field);
  zoned.push([0, 0], [5, 5]);

  stream.subscribe("zones", 2);
  await tick(0);
  expect(messages[0]!.summary).toEqual([4, 50]);
  expect([...new Int32Array(messages[0]!.chunks[0]!.buildings!)]).toEqual([
    1, 2, 4,
  ]);
  expect([...new Uint8Array(messages[0]!.chunks[0]!.field!)]).toEqual([
    ...field,
  ]);
  await tick(updateMs * 3);
  expect(messages).toHaveLength(1);
  expect(zones).toHaveBeenCalledTimes(2);

  field.set([1], 2);
  clock.now = updateMs * 10;
  stream.invalidate(0, 0);
  stream.poke();
  await tick(0);
  expect(messages[1]).toMatchObject({ version: 2, summary: [5, 40] });
});

it("colors the roads by the traffic speed and resends new numbers", async () => {
  const { stream, messages, traffic, tick } = setup();
  stream.subscribe("traffic", 4);
  await tick(0);
  expect(messages[0]!.summary).toEqual([]);

  traffic.speeds = [{ id: "road", speedRatio: 0.2, vehicleCount: 3 }];
  await tick();
  expect(messages[1]!.summary).toEqual([20, 1]);
  const lines = new Float32Array(messages[1]!.chunks[0]!.lines!);
  expect(lines[6]).toBeGreaterThan(0);

  await tick(updateMs * 3);
  expect(messages).toHaveLength(2);
});

it("computes nothing without a subscription and rejects unknown layers", async () => {
  const { stream, messages, buildings, lanes, tick } = setup();
  expect(stream.subscribe("core:missing", 1)).toBe(false);
  await tick(updateMs * 3);
  expect(messages).toEqual([]);
  expect(buildings).not.toHaveBeenCalled();
  expect(lanes).not.toHaveBeenCalled();
});

it("sends only the changed chunks and the chunks that left", async () => {
  const { stream, resident, messages, clock, lanes, tick } = setup();
  stream.subscribe("debug-ground", 3);
  await tick(0);
  expect(messages).toHaveLength(1);
  expect(isLayerDataMessage(messages[0])).toBe(true);
  expect(messages[0]).toMatchObject({
    worldId: 7,
    requestId: 3,
    layerId: "debug-ground",
    version: 1,
    removed: [],
  });
  const [chunk] = messages[0]!.chunks;
  expect(chunk!.field!.byteLength).toBe(
    GAME_CONSTANTS.grid.tilesPerChunkEdge ** 2,
  );
  // The height of a bridge lane stays in the line.
  expect([...new Float32Array(chunk!.lines!)].slice(0, 6)).toEqual([
    1, 5, 1, 9, 9, 1,
  ]);

  await tick(updateMs * 2);
  expect(messages).toHaveLength(1);
  expect(lanes).toHaveBeenCalledTimes(1);

  clock.now = debugPhaseMs;
  await tick();
  expect(messages[1]).toMatchObject({ version: 2 });

  resident.delete("0,0");
  await tick();
  expect(messages[2]).toMatchObject({
    version: 3,
    chunks: [],
    removed: [[0, 0]],
  });
});

it("decodes buildings again only after the chunk changed and stops", async () => {
  const { stream, messages, buildings, tick } = setup();
  stream.subscribe("debug-buildings", 1);
  await tick(0);
  await tick(updateMs * 2);
  expect(buildings).toHaveBeenCalledTimes(1);
  expect(messages[0]!.chunks[0]!.buildings!.byteLength).toBe(12);

  buildings.mockResolvedValue([]);
  stream.invalidate(0, 0);
  await tick();
  expect(messages[1]!.chunks[0]!.buildings!.byteLength).toBe(0);

  stream.unsubscribe();
  stream.invalidate(0, 0);
  await tick(updateMs * 3);
  expect(buildings).toHaveBeenCalledTimes(2);
  expect(messages).toHaveLength(2);
});

it("validates layer commands", () => {
  expect(isLayerCommand({ t: "layer.unsubscribe" })).toBe(true);
  expect(
    isLayerCommand({ t: "layer.subscribe", layerId: "a", requestId: 1 }),
  ).toBe(true);
  expect(isLayerCommand({ t: "layer.subscribe", layerId: "a" })).toBe(false);
});

it("streams only local fields for the normal city", async () => {
  const { stream, messages, buildings, zoned, zones, tick } = setup();
  zoned.push([5, 5]);
  stream.subscribe("vacant-zones", 5);
  await tick(0);
  expect(zones).toHaveBeenCalledTimes(1);
  expect(buildings).not.toHaveBeenCalled();
  expect(messages[0]!.chunks[0]!.field).toBeDefined();
  expect(messages[0]!.summary).toEqual([]);
});
