import { describe, expect, it, vi } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  footprintDistance,
  limitZones,
  planChunks,
  preloadRingsFor,
  shiftedOrigin,
} from "./chunk-plan";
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

  it("plans only chunks touching a rotated far-zoom footprint", () => {
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    const far = {
      x: 37,
      z: -61,
      alpha: (-55 * Math.PI) / 180,
      width: 295,
      height: GAME_CONSTANTS.graphics.lodMaxViewHeightMeters,
    };
    const zones = planChunks(far, 256);
    const ids = new Set(zones.map(({ cx, cz }) => `${cx},${cz}`));
    const visible = new Set(
      zones.filter((zone) => zone.visible).map(({ cx, cz }) => `${cx},${cz}`),
    );
    // Every ground point of the footprint lies in a visible chunk.
    const pitch = (GAME_CONSTANTS.camera.pitchDegrees * Math.PI) / 180;
    const depth = far.height / Math.sin(pitch);
    const cos = Math.cos(far.alpha);
    const sin = Math.sin(far.alpha);
    for (let i = 0; i <= 20; i++) {
      for (let j = 0; j <= 20; j++) {
        const v = (i / 20 - 0.5) * depth;
        const h = (j / 20 - 0.5) * far.width;
        const x = far.x + v * cos - h * sin;
        const z = far.z + v * sin + h * cos;
        expect(
          visible.has(`${Math.floor(x / size)},${Math.floor(z / size)}`),
        ).toBe(true);
      }
    }
    expect([...visible].every((id) => ids.has(id))).toBe(true);
    // The axis-aligned bounds plus the same rings would cover far more chunks.
    const extentX =
      (Math.abs(sin) * far.width) / 2 + (Math.abs(cos) * depth) / 2;
    const extentZ =
      (Math.abs(cos) * far.width) / 2 + (Math.abs(sin) * depth) / 2;
    const ring = GAME_CONSTANTS.streaming.preloadChunkRings;
    const span = (center: number, extent: number) =>
      Math.min(8, Math.floor((center + extent) / size) + ring) -
      Math.max(-9, Math.floor((center - extent) / size) - ring) +
      1;
    const bounds = span(far.x, extentX) * span(far.z, extentZ);
    expect(zones.length).toBeLessThan(bounds * 0.8);
    expect(visible.size).toBeLessThan(zones.length);
    expect(planChunks(far, 256, 0).every((zone) => zone.visible)).toBe(true);
    expect(() => planChunks(far, 256, -1)).toThrow();
  });

  it("trims far-zoom preload and caps rendered chunks without dropping visible ones", () => {
    const max = GAME_CONSTANTS.streaming.maxRenderedChunks;
    const height = GAME_CONSTANTS.graphics.lodMaxViewHeightMeters;
    const portrait = {
      x: 37,
      z: -61,
      alpha: (-55 * Math.PI) / 180,
      width: 295,
      height,
    };
    expect(preloadRingsFor(160)).toBe(
      GAME_CONSTANTS.streaming.preloadChunkRings,
    );
    expect(preloadRingsFor(height)).toBeLessThan(
      GAME_CONSTANTS.streaming.preloadChunkRings,
    );
    const far = planChunks(portrait, 256, preloadRingsFor(height));
    expect(far.length).toBeLessThan(planChunks(portrait, 256).length);
    expect(far.length).toBeLessThanOrEqual(max);

    const landscape = { ...portrait, width: 1408 };
    const wide = planChunks(landscape, 256, preloadRingsFor(height));
    const visible = wide.filter((zone) => zone.visible);
    expect(visible.length).toBeGreaterThan(max);
    expect(limitZones(wide, landscape)).toEqual(visible);

    const cap = visible.length + 5;
    const limited = limitZones(wide, landscape, cap);
    expect(limited).toHaveLength(cap);
    const ids = (zones: readonly { cx: number; cz: number }[]) =>
      zones.map(({ cx, cz }) => `${cx},${cz}`).sort();
    expect(ids(limitZones([...wide].reverse(), landscape, cap))).toEqual(
      ids(limited),
    );
    const kept = Math.max(
      ...limited
        .filter((zone) => !zone.visible)
        .map(({ cx, cz }) => footprintDistance(landscape, cx, cz)),
    );
    const dropped = wide.filter((zone) => !limited.includes(zone));
    expect(
      dropped.every(
        ({ cx, cz }) => footprintDistance(landscape, cx, cz) >= kept,
      ),
    ).toBe(true);
  });

  it("keeps the rendered set within the cap while flying at far zoom", () => {
    const live = new Set<string>();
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
    const streamer = new ChunkStreamer(
      GAME_CONSTANTS.streaming.stressMapTilesPerEdge,
      { want, release: vi.fn() },
      {
        setChunk: (cx, cz, _buffer, render) => {
          if (render) live.add(`${cx},${cz}`);
        },
        setRenderable: (cx, cz, render) => {
          if (render) live.add(`${cx},${cz}`);
          else live.delete(`${cx},${cz}`);
        },
        remove: (cx, cz) => live.delete(`${cx},${cz}`),
        updateCamera: () => {},
        isRendered: (cx, cz) => live.has(`${cx},${cz}`),
        isIdle: () => true,
        dispose: () => live.clear(),
      },
    );
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    const height = GAME_CONSTANTS.graphics.lodMaxViewHeightMeters;
    for (let step = -20; step <= 20; step++) {
      const view = {
        x: step * size * 0.5,
        z: step * size * 0.25,
        alpha: (-55 * Math.PI) / 180,
        width: 295,
        height,
      };
      streamer.update(view);
      expect(live.size).toBeLessThanOrEqual(
        GAME_CONSTANTS.streaming.maxRenderedChunks,
      );
      expect(
        planChunks(view, 1024, 0).every(({ cx, cz }) =>
          live.has(`${cx},${cz}`),
        ),
      ).toBe(true);
    }
    streamer.dispose();
  });

  it("keeps rendered chunks across small pans at the preload edge", () => {
    const remove = vi.fn();
    const setRenderable = vi.fn();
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
    const streamer = new ChunkStreamer(
      GAME_CONSTANTS.streaming.stressMapTilesPerEdge,
      { want, release: vi.fn() },
      {
        setChunk: vi.fn(),
        setRenderable,
        remove,
        updateCamera: vi.fn(),
        isRendered: () => true,
        isIdle: () => true,
        dispose: vi.fn(),
      },
    );
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    streamer.update(camera);
    want.mockClear();
    for (let step = 0; step < 4; step++) {
      streamer.update({ ...camera, x: size });
      streamer.update(camera);
    }
    expect(remove).not.toHaveBeenCalled();
    expect(setRenderable).not.toHaveBeenCalledWith(
      expect.any(Number),
      expect.any(Number),
      false,
    );
    // Only the first step forward requested a new column.
    expect(want).toHaveBeenCalledTimes(1);
    const dropped = () =>
      remove.mock.calls.length +
      setRenderable.mock.calls.filter(([, , render]) => !render).length;
    streamer.update({ ...camera, x: 2 * size });
    expect(dropped()).toBeGreaterThan(0);
    streamer.dispose();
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
    const chunkTotal = want.mock.calls[0][0].length;
    const meshTotal = planChunks(camera, 1024).length;
    const total = chunkTotal + meshTotal;
    expect(streamer.getLoadingProgress()).toEqual({ completed: 0, total });
    expect(streamer.getStageProgress()).toEqual({
      chunks: { completed: 0, total: chunkTotal },
      meshes: { completed: 0, total: meshTotal },
    });
    expect(streamer.diagnostics).toEqual({
      loading: want.mock.calls[0][0].length,
      resident: 0,
      visible: planChunks(camera, 1024).filter((zone) => zone.visible).length,
      render: planChunks(camera, 1024).length,
    });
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
    expect(streamer.getStageProgress().chunks.completed).toBe(1);
    expect(streamer.diagnostics.resident).toBe(1);
    expect(streamer.diagnostics.loading).toBe(want.mock.calls[0][0].length - 1);
    isRendered.mockImplementation((x, z) => x === cx && z === cz);
    expect(streamer.getLoadingProgress()).toEqual({ completed: 2, total });
    expect(streamer.getStageProgress().meshes.completed).toBe(1);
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

  it("allows entry when the visible chunks are ready before preload meshes", () => {
    const visibleIds = new Set(
      planChunks(camera, 128, 0)
        .filter((zone) => zone.visible)
        .map(({ cx, cz }) => `${cx},${cz}`),
    );
    const rendered = new Set(visibleIds);
    const streamer = new ChunkStreamer(
      128,
      {
        want: (list) => {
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
        },
        release: vi.fn(),
      },
      {
        setChunk: vi.fn(),
        setRenderable: vi.fn(),
        remove: vi.fn(),
        updateCamera: vi.fn(),
        isRendered: (cx, cz) => rendered.has(`${cx},${cz}`),
        isIdle: () => false,
        dispose: vi.fn(),
      },
    );

    streamer.update(camera);

    expect(streamer.isVisibleReady()).toBe(true);
    const ready = { completed: visibleIds.size, total: visibleIds.size };
    expect(streamer.getStageProgress(true)).toEqual({
      chunks: ready,
      meshes: ready,
    });
    expect(streamer.getStageProgress().meshes.total).toBeGreaterThan(
      visibleIds.size,
    );
    expect(streamer.isReady()).toBe(false);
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
    streamer.receive({ ...message, kinds: ["zones"] });
    expect(setChunk).toHaveBeenCalledTimes(6);
    streamer.receive({ ...message, kinds: ["roads", "zones"] });
    expect(setChunk).toHaveBeenCalledTimes(7);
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
      const view = { ...camera, x: cx * size };
      streamer.update(view);
      largestSet = Math.max(largestSet, live.size);
      const ids = (rings?: number) =>
        new Set(
          planChunks(view, 1024, rings).map(({ cx, cz }) => `${cx},${cz}`),
        );
      const kept = ids(
        GAME_CONSTANTS.streaming.preloadChunkRings +
          GAME_CONSTANTS.streaming.unloadHysteresisChunkRings,
      );
      expect([...ids()].every((id) => live.has(id))).toBe(true);
      expect([...live].every((id) => kept.has(id))).toBe(true);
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
