import {
  GAME_CONSTANTS,
  isLayerCommand,
  isLayerDataMessage,
  type LayerDataMessage,
} from "@vgdev/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
        points: [
          { x: 1, y: 5, z: 1 },
          { x: 9, y: 9, z: 1 },
        ],
      },
    ],
  }));
  const stream = new LayerStream(
    {
      worldId: () => 7,
      residentChunks: () => resident,
      buildings,
      lanes,
      post: (message) => messages.push(message),
      onError: (error) => {
        throw error;
      },
    },
    () => clock.now,
  );
  const tick = (ms: number = updateMs) => vi.advanceTimersByTimeAsync(ms);
  return { stream, resident, messages, clock, buildings, lanes, tick };
}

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
