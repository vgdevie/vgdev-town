import { describe, expect, it, vi } from "vitest";
import { GAME_CONSTANTS, MENU_PLANET } from "@vgdev/shared";
import type { MeshRequest, MeshResponse } from "./mesh-protocol";
import { TerrainMeshQueue } from "./terrain-mesh-queue";

class FakeWorker {
  readonly messages: MeshRequest[] = [];
  terminated = false;
  private listener: ((event: MessageEvent<MeshResponse>) => void) | undefined;

  addEventListener(
    type: "message",
    listener: (event: MessageEvent<MeshResponse>) => void,
  ): void;
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  addEventListener(type: "messageerror", listener: () => void): void;
  addEventListener(
    type: "message" | "error" | "messageerror",
    listener:
      | ((event: MessageEvent<MeshResponse>) => void)
      | ((event: ErrorEvent) => void)
      | (() => void),
  ): void {
    if (type === "message")
      this.listener = listener as (event: MessageEvent<MeshResponse>) => void;
  }

  postMessage(message: MeshRequest, transfer: Transferable[] = []): void {
    this.messages.push(structuredClone(message, { transfer }));
  }

  reply(message: MeshResponse): void {
    this.listener?.({ data: message } as MessageEvent<MeshResponse>);
  }

  terminate(): void {
    this.terminated = true;
  }
}

const camera = { x: 0, z: 0, alpha: 0, width: 100, height: 100 };
const geometry = {
  positions: new Float32Array(),
  normals: new Float32Array(),
  uvs: new Float32Array(),
  colors: new Float32Array(),
  indices: new Uint16Array(),
  surfaceHalo: new Uint8Array(),
  lightingBands: new Uint8Array(),
  vegetationSuppression: new Uint8Array(),
  walls: {
    positions: new Float32Array(),
    normals: new Float32Array(),
    uvs: new Float32Array(),
    colors: new Float32Array(),
    indices: new Uint16Array(),
  },
};
const water = {
  positions: new Float32Array(),
  uvs: new Float32Array(),
  colors: new Float32Array(),
  indices: new Uint16Array(),
  waterMask: new Uint8Array(
    Math.ceil(
      (GAME_CONSTANTS.grid.tilesPerChunkEdge *
        GAME_CONSTANTS.grid.tilesPerChunkEdge) /
        8,
    ),
  ),
};
const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const buildingMask = () => new ArrayBuffer(side ** 2 / 8);
const singleChunk = { minX: 0, minZ: 0, maxX: side - 1, maxZ: side - 1 };

function builds(worker: FakeWorker): Extract<MeshRequest, { t: "build" }>[] {
  return worker.messages.filter((message) => message.t === "build");
}

describe("terrain mesh queue", () => {
  it.each([false, true])(
    "bounds eager uploads and rechecks queued revisions (remove=%s)",
    (remove) => {
      const worker = new FakeWorker();
      let clock = 0;
      const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
      const target = {
        set: vi.fn(() => {
          clock += MENU_PLANET.meshApplyBudgetMs;
        }),
        remove: vi.fn(),
      };
      const queue = new TerrainMeshQueue(
        target,
        vi.fn(),
        { ...singleChunk, maxX: side * 2 - 1 },
        worker,
      );
      try {
        for (const cx of [0, 1])
          queue.setChunk(cx, 0, new ArrayBuffer(1), true, buildingMask());
        queue.setEager(true);
        queue.updateCamera(camera);
        for (const index of [0, 1]) {
          worker.reply({
            t: "mesh",
            requestId: builds(worker)[index].requestId,
            geometry,
            water,
          });
        }
        expect(target.set).toHaveBeenCalledTimes(1);
        expect(queue.isIdle()).toBe(false);
        expect(queue.takeDiagnostics().pending).toBe(1);
        if (remove) queue.remove(1, 0);
        queue.updateCamera(camera);
        expect(target.set).toHaveBeenCalledTimes(remove ? 1 : 2);
        expect(queue.takeLoadTotals().discarded).toBe(remove ? 1 : 0);
        if (!remove) expect(queue.isIdle()).toBe(true);
      } finally {
        now.mockRestore();
        queue.dispose();
      }
    },
  );

  it("clones shared art once and forwards the worker pixels without copying", () => {
    const worker = new FakeWorker();
    const target = { set: vi.fn(), remove: vi.fn() };
    const terrainTexture = {
      art: { palette: Uint8Array.of(1), textureIndices: [Uint8Array.of(0)] },
      seed: 123n,
    };
    const queue = new TerrainMeshQueue(
      target,
      vi.fn(),
      singleChunk,
      worker,
      undefined,
      terrainTexture,
    );
    expect(worker.messages[0]).toMatchObject({
      t: "configure",
      terrainTexture,
    });
    expect(terrainTexture.art.palette.byteLength).toBe(1);
    queue.setChunk(0, 0, new ArrayBuffer(1), true, buildingMask());
    queue.updateCamera(camera);
    const texture = { pixels: Uint8Array.of(1, 2, 3, 4), width: 1, height: 1 };
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[0].requestId,
      geometry,
      water,
      texture,
      textureMs: 2,
    });
    expect(target.set.mock.calls[0][4]).toBe(texture);
    expect(queue.takeLoadTotals()).toMatchObject({
      textureMs: 2,
      textureMaxMs: 2,
    });
    queue.dispose();
  });

  it("records completed and discarded jobs per interval only while recording", () => {
    const now = vi.spyOn(performance, "now");
    now
      .mockReturnValueOnce(100)
      .mockReturnValueOnce(125)
      .mockReturnValueOnce(126)
      .mockReturnValueOnce(130);
    const worker = new FakeWorker();
    const queue = new TerrainMeshQueue(
      { set: vi.fn(), remove: vi.fn() },
      vi.fn(),
      singleChunk,
      worker,
    );
    queue.setRecording(true);
    queue.setChunk(0, 0, new ArrayBuffer(1), true, buildingMask());
    queue.updateCamera(camera);
    expect(queue.takeDiagnostics()).toMatchObject({ active: true, pending: 0 });
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[0].requestId,
      geometry,
      water,
      textureMs: 8,
    });
    expect(queue.takeDiagnostics()).toMatchObject({
      completed: 1,
      discarded: 0,
      active: false,
      workerMs: 25,
      workerMaxMs: 25,
      textureMs: 8,
      textureMaxMs: 8,
      applyMs: 4,
      applyMaxMs: 4,
    });
    expect(queue.takeDiagnostics()).toMatchObject({
      completed: 0,
      workerMs: 0,
      textureMs: 0,
      textureMaxMs: 0,
      applyMs: 0,
    });
    queue.setChunk(0, 0, new ArrayBuffer(1), true, buildingMask());
    queue.updateCamera(camera);
    queue.setChunk(0, 0, new ArrayBuffer(1), true, buildingMask());
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[1].requestId,
      geometry,
      water,
    });
    expect(queue.takeDiagnostics()).toMatchObject({
      completed: 0,
      discarded: 1,
      pending: 1,
    });
    queue.setRecording(false);
    queue.updateCamera(camera);
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[2].requestId,
      geometry,
      water,
    });
    expect(queue.takeDiagnostics()).toMatchObject({
      completed: 0,
      discarded: 0,
    });
    queue.dispose();
    now.mockRestore();
  });

  it("prioritizes the current camera and starts at most one build per frame", () => {
    const worker = new FakeWorker();
    const target = { set: vi.fn(), remove: vi.fn() };
    const queue = new TerrainMeshQueue(
      target,
      vi.fn(),
      { minX: side, minZ: 0, maxX: side * 6 - 1, maxZ: side - 1 },
      worker,
    );
    for (const cx of [5, 1, 3])
      queue.setChunk(cx, 0, new ArrayBuffer(1), true, buildingMask());
    for (const cx of [2, 4])
      queue.setChunk(cx, 0, new ArrayBuffer(1), false, buildingMask());
    queue.updateCamera(camera);
    queue.updateCamera(camera);
    expect(builds(worker)).toHaveLength(1);
    expect(builds(worker)[0]).toMatchObject({ cx: 1, cz: 0 });
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[0].requestId,
      geometry,
      water,
    });
    expect(target.set).toHaveBeenCalledTimes(1);
    expect(builds(worker)).toHaveLength(1);
    queue.updateCamera({ ...camera, x: 900 });
    expect(builds(worker)[1]).toMatchObject({ cx: 5, cz: 0 });
    queue.dispose();
    expect(worker.terminated).toBe(true);
    expect(target.remove).toHaveBeenCalledWith(1, 0);
  });

  it("starts the next build on reply while eager and counts load totals without recording", () => {
    const worker = new FakeWorker();
    const queue = new TerrainMeshQueue(
      { set: vi.fn(), remove: vi.fn() },
      vi.fn(),
      { minX: side, minZ: 0, maxX: side * 4 - 1, maxZ: side - 1 },
      worker,
    );
    for (const cx of [1, 2, 3])
      queue.setChunk(cx, 0, new ArrayBuffer(1), true, buildingMask());
    queue.setEager(true);
    queue.updateCamera(camera);
    for (const cx of [1, 2]) {
      const build = builds(worker).at(-1);
      expect(build).toMatchObject({ cx });
      worker.reply({ t: "mesh", requestId: build!.requestId, geometry, water });
    }
    expect(builds(worker)).toHaveLength(3);
    queue.setEager(false);
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[2].requestId,
      geometry,
      water,
    });
    expect(queue.takeLoadTotals()).toMatchObject({ completed: 3 });
    expect(queue.takeDiagnostics()).toMatchObject({ completed: 0 });
    expect(queue.takeLoadTotals()).toMatchObject({ completed: 0 });
    queue.dispose();
  });

  it("discards obsolete builds when chunks or neighboring chunks change", () => {
    const worker = new FakeWorker();
    const target = { set: vi.fn(), remove: vi.fn() };
    const queue = new TerrainMeshQueue(
      target,
      vi.fn(),
      { ...singleChunk, maxX: side * 2 - 1 },
      worker,
    );
    queue.setChunk(0, 0, new ArrayBuffer(1), true, buildingMask());
    queue.setChunk(1, 0, new ArrayBuffer(1), false, buildingMask());
    queue.updateCamera(camera);
    const old = builds(worker)[0];
    queue.setChunk(1, 0, new ArrayBuffer(1), false, buildingMask());
    worker.reply({ t: "mesh", requestId: old.requestId, geometry, water });
    expect(target.set).not.toHaveBeenCalled();
    queue.updateCamera(camera);
    const current = builds(worker)[1];
    queue.remove(0, 0);
    queue.setChunk(0, 0, new ArrayBuffer(1), true, buildingMask());
    worker.reply({ t: "mesh", requestId: current.requestId, geometry, water });
    expect(target.set).not.toHaveBeenCalled();
    queue.updateCamera(camera);
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[2].requestId,
      geometry,
      water,
    });
    expect(target.set).toHaveBeenCalledTimes(1);
    queue.dispose();
  });

  it("surfaces worker errors and disposes rendered meshes", () => {
    const worker = new FakeWorker();
    const target = { set: vi.fn(), remove: vi.fn() };
    const onError = vi.fn();
    const queue = new TerrainMeshQueue(target, onError, singleChunk, worker);
    queue.setChunk(0, 0, new ArrayBuffer(1), true, buildingMask());
    queue.updateCamera(camera);
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[0].requestId,
      geometry,
      water,
    });
    worker.reply({ t: "error", message: "decode failed" });
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Mesh worker: decode failed" }),
    );
    expect(worker.terminated).toBe(true);
    expect(target.remove).toHaveBeenCalledWith(0, 0);
  });

  it("surfaces material creation failures instead of leaving a pending chunk", () => {
    const worker = new FakeWorker();
    const target = {
      set: vi.fn(() => {
        throw new Error("material creation failed");
      }),
      remove: vi.fn(),
    };
    const onError = vi.fn();
    const queue = new TerrainMeshQueue(target, onError, singleChunk, worker);
    queue.setChunk(0, 0, new ArrayBuffer(1), true, buildingMask());
    queue.updateCamera(camera);
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[0].requestId,
      geometry,
      water,
    });
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "material creation failed" }),
    );
    expect(worker.terminated).toBe(true);
  });

  it("waits for the diagonal water halo and invalidates a build when it changes", () => {
    const worker = new FakeWorker();
    const target = { set: vi.fn(), remove: vi.fn() };
    const queue = new TerrainMeshQueue(
      target,
      vi.fn(),
      { minX: -side, minZ: -side, maxX: side * 2 - 1, maxZ: side * 2 - 1 },
      worker,
    );
    for (let z = -1; z <= 1; z++) {
      for (let x = -1; x <= 1; x++) {
        if (x === 1 && z === 1) continue;
        queue.setChunk(
          x,
          z,
          new ArrayBuffer(1),
          x === 0 && z === 0,
          buildingMask(),
        );
      }
    }
    queue.updateCamera(camera);
    expect(builds(worker)).toHaveLength(0);
    queue.setChunk(1, 1, new ArrayBuffer(1), false, buildingMask());
    queue.updateCamera(camera);
    const first = builds(worker)[0];
    queue.setChunk(1, 1, new ArrayBuffer(1), false, buildingMask());
    worker.reply({ t: "mesh", requestId: first.requestId, geometry, water });
    expect(target.set).not.toHaveBeenCalled();
    queue.updateCamera(camera);
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[1].requestId,
      geometry,
      water,
    });
    expect(target.set).toHaveBeenCalledTimes(1);
    queue.dispose();
  });
});
