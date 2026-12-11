import { describe, expect, it, vi } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { planChunks, shiftedOrigin } from "./chunk-plan";
import { ChunkStreamer } from "./chunk-streamer";

const camera = { x: 0, z: 0, alpha: 0, width: 160, height: 160 };
const buildingMask = () =>
  new ArrayBuffer(GAME_CONSTANTS.grid.tilesPerChunkEdge ** 2 / 8);

describe("chunk streaming", () => {
  it("limits the visible and preload zones to the map and its generated fog ring", () => {
    const zones = planChunks(camera, 128);
    expect(zones.some((zone) => zone.visible)).toBe(true);
    expect(zones.some((zone) => !zone.visible)).toBe(true);
    expect(
      zones.every(({ cx, cz }) => cx >= -5 && cx < 5 && cz >= -5 && cz < 5),
    ).toBe(true);
    const edge = planChunks({ ...camera, x: 640, z: 640 }, 128);
    expect(edge.some(({ cx, cz }) => cx === 4 && cz === 4)).toBe(true);
    expect(edge.some(({ cx, cz }) => cx > 4 || cz > 4)).toBe(false);
    const negativeEdge = planChunks({ ...camera, x: -640, z: -640 }, 128);
    expect(negativeEdge.some(({ cx, cz }) => cx === -5 && cz === -5)).toBe(
      true,
    );
    expect(planChunks({ ...camera, x: 100000 }, 128)).toEqual([]);
    expect(() => planChunks(camera, 127)).toThrow();
  });

  it("unloads meshes and ignores responses for released chunks", () => {
    const want = vi.fn();
    const release = vi.fn();
    const setChunk = vi.fn();
    const remove = vi.fn();
    const isRendered = vi.fn<(cx: number, cz: number) => boolean>(() => false);
    const streamer = new ChunkStreamer(
      1024,
      { want, release },
      {
        setChunk,
        setRenderable: vi.fn(),
        remove,
        updateCamera: vi.fn(),
        isRendered,
        isIdle: () => true,
        dispose: vi.fn(),
      },
    );
    expect(streamer.hasChunk(0, 0)).toBe(false);
    streamer.update(camera);
    const first = want.mock.calls[0]?.[0]?.[0];
    if (!first) throw new Error("Expected a chunk request.");
    const [cx, cz] = first;
    const total =
      want.mock.calls[0][0].length + planChunks(camera, 1024).length;
    expect(streamer.getLoadingProgress()).toEqual({ completed: 0, total });
    expect(streamer.hasChunk(cx, cz)).toBe(true);
    const buffer = new ArrayBuffer(1);
    streamer.receive({
      t: "chunk.data",
      worldId: 0,
      cx,
      cz,
      kinds: ["terrain"],
      buffers: [buffer, buildingMask()],
    });
    expect(setChunk).toHaveBeenCalledWith(
      cx,
      cz,
      buffer,
      true,
      expect.any(ArrayBuffer),
    );
    expect(streamer.getLoadingProgress()).toEqual({ completed: 1, total });
    isRendered.mockImplementation((x, z) => x === cx && z === cz);
    expect(streamer.getLoadingProgress()).toEqual({ completed: 2, total });
    streamer.update({ ...camera, x: 5000 });
    expect(streamer.hasChunk(cx, cz)).toBe(false);
    expect(remove).toHaveBeenCalledWith(cx, cz);
    expect(release.mock.calls.flat(2)).toContainEqual([cx, cz]);
    streamer.receive({
      t: "chunk.data",
      worldId: 0,
      cx,
      cz,
      kinds: ["terrain"],
      buffers: [buffer, buildingMask()],
    });
    expect(setChunk).toHaveBeenCalledTimes(1);
    expect(streamer.getLoadingProgress().completed).toBe(0);
    streamer.dispose();
  });

  it("remeshes updated resident chunks and rejects invalid terrain buffers", () => {
    const setChunk = vi.fn();
    const want = vi.fn();
    const streamer = new ChunkStreamer(
      128,
      { want, release: vi.fn() },
      {
        setChunk,
        setRenderable: vi.fn(),
        remove: vi.fn(),
        updateCamera: vi.fn(),
        isRendered: () => false,
        isIdle: () => true,
        dispose: vi.fn(),
      },
    );
    streamer.update(camera);
    const [cx, cz] = want.mock.calls[0][0][0];
    const message = {
      t: "chunk.data" as const,
      worldId: 0,
      cx,
      cz,
      kinds: ["terrain"],
      buffers: [new ArrayBuffer(1), buildingMask()],
    };
    streamer.receive(message);
    streamer.receive(message);
    expect(setChunk).toHaveBeenCalledTimes(2);
    streamer.receive({ ...message, kinds: ["roads"] });
    streamer.receive({ ...message, kinds: ["terrain", "roads"] });
    streamer.receive({ ...message, kinds: ["buildings"] });
    streamer.receive({ ...message, kinds: ["props"] });
    expect(setChunk).toHaveBeenCalledTimes(6);
    expect(() =>
      streamer.receive({ ...message, kinds: ["roads", "roads"] }),
    ).toThrow("Invalid terrain chunk data.");
    expect(() => streamer.receive({ ...message, buffers: [] })).toThrow(
      "Invalid terrain chunk data.",
    );
    expect(() =>
      streamer.receive({
        ...message,
        buffers: [message.buffers[0]],
        buildingMaskError: "unsupported_buildings_version",
      }),
    ).toThrow("unsupported_buildings_version");
    streamer.dispose();
  });

  it("shifts strictly beyond 2 km to the camera chunk, including negative positions", () => {
    const threshold = GAME_CONSTANTS.streaming.originShiftDistanceMeters;
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    expect(shiftedOrigin(threshold, 0, 0, 0)).toBeUndefined();
    expect(shiftedOrigin(-threshold - 1, 0, 0, 0)).toEqual([
      Math.floor((-threshold - 1) / size) * size,
      0,
    ]);
  });

  it("keeps live meshes bounded during a flight across the stress map", () => {
    const live = new Set<string>();
    const resident = new Set<string>();
    const want = vi.fn((list: readonly [number, number, number][]) => {
      for (const [cx, cz] of list) {
        streamer.receive({
          t: "chunk.data",
          worldId: 0,
          cx,
          cz,
          kinds: ["terrain"],
          buffers: [new ArrayBuffer(1), buildingMask()],
        });
      }
    });
    const release = vi.fn();
    const streamer = new ChunkStreamer(
      GAME_CONSTANTS.streaming.stressMapTilesPerEdge,
      { want, release },
      {
        setChunk: (cx, cz, _buffer, render) => {
          resident.add(`${cx},${cz}`);
          if (render) live.add(`${cx},${cz}`);
        },
        setRenderable: (cx, cz, render) => {
          if (render) live.add(`${cx},${cz}`);
          else live.delete(`${cx},${cz}`);
        },
        remove: (cx, cz) => {
          expect(resident.delete(`${cx},${cz}`)).toBe(true);
          live.delete(`${cx},${cz}`);
        },
        updateCamera: () => {},
        isRendered: (cx, cz) => live.has(`${cx},${cz}`),
        isIdle: () => true,
        dispose: () => live.clear(),
      },
    );
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    let largestSet = 0;
    for (let cx = -30; cx <= 30; cx++) {
      streamer.update({ ...camera, x: cx * size });
      largestSet = Math.max(largestSet, live.size);
      expect(live.size).toBe(
        planChunks({ ...camera, x: cx * size }, 1024).length,
      );
    }
    expect(largestSet).toBeLessThan(100);
    expect(release).toHaveBeenCalled();
    streamer.dispose();
    expect(live.size).toBe(0);
  });

  it("requests a separate, bounded data-only halo for water", () => {
    const want = vi.fn();
    const setChunk = vi.fn();
    const streamer = new ChunkStreamer(
      GAME_CONSTANTS.streaming.stressMapTilesPerEdge,
      { want, release: vi.fn() },
      {
        setChunk,
        setRenderable: vi.fn(),
        remove: vi.fn(),
        updateCamera: vi.fn(),
        isRendered: () => false,
        isIdle: () => true,
        dispose: vi.fn(),
      },
    );
    streamer.update(camera);
    const halo = want.mock.calls[0][0].find(
      (item: [number, number, number]) => item[2] === 2,
    );
    expect(halo).toBeDefined();
    const [cx, cz] = halo;
    const buffer = new ArrayBuffer(1);
    streamer.receive({
      t: "chunk.data",
      worldId: 0,
      cx,
      cz,
      kinds: ["terrain"],
      buffers: [buffer, buildingMask()],
    });
    expect(setChunk).toHaveBeenCalledWith(
      cx,
      cz,
      buffer,
      false,
      expect.any(ArrayBuffer),
    );
    streamer.dispose();
  });
});
