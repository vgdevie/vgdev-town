import { describe, expect, it, vi } from "vitest";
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
  indices: new Uint16Array(),
  surfaceHalo: new Uint8Array(),
  lightingBands: new Uint8Array(),
};

function builds(worker: FakeWorker): Extract<MeshRequest, { t: "build" }>[] {
  return worker.messages.filter((message) => message.t === "build");
}

describe("terrain mesh queue", () => {
  it("prioritizes the current camera and starts at most one build per frame", () => {
    const worker = new FakeWorker();
    const target = { set: vi.fn(), remove: vi.fn() };
    const queue = new TerrainMeshQueue(target, vi.fn(), worker);
    for (const cx of [5, 1, 3]) queue.setChunk(cx, 0, new ArrayBuffer(1));
    queue.updateCamera(camera);
    queue.updateCamera(camera);
    expect(builds(worker)).toHaveLength(1);
    expect(builds(worker)[0]).toMatchObject({ cx: 1, cz: 0 });
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[0].requestId,
      geometry,
    });
    expect(target.set).toHaveBeenCalledTimes(1);
    expect(builds(worker)).toHaveLength(1);
    queue.updateCamera({ ...camera, x: 900 });
    expect(builds(worker)[1]).toMatchObject({ cx: 5, cz: 0 });
    queue.dispose();
    expect(worker.terminated).toBe(true);
    expect(target.remove).toHaveBeenCalledWith(1, 0);
  });

  it("discards obsolete builds when chunks or neighboring chunks change", () => {
    const worker = new FakeWorker();
    const target = { set: vi.fn(), remove: vi.fn() };
    const queue = new TerrainMeshQueue(target, vi.fn(), worker);
    queue.setChunk(0, 0, new ArrayBuffer(1));
    queue.updateCamera(camera);
    const old = builds(worker)[0];
    queue.setChunk(1, 0, new ArrayBuffer(1));
    worker.reply({ t: "mesh", requestId: old.requestId, geometry });
    expect(target.set).not.toHaveBeenCalled();
    queue.updateCamera(camera);
    const current = builds(worker)[1];
    queue.remove(0, 0);
    queue.setChunk(0, 0, new ArrayBuffer(1));
    worker.reply({ t: "mesh", requestId: current.requestId, geometry });
    expect(target.set).not.toHaveBeenCalled();
    queue.updateCamera(camera);
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[2].requestId,
      geometry,
    });
    expect(target.set).toHaveBeenCalledTimes(1);
    queue.dispose();
  });

  it("surfaces worker errors and disposes rendered meshes", () => {
    const worker = new FakeWorker();
    const target = { set: vi.fn(), remove: vi.fn() };
    const onError = vi.fn();
    const queue = new TerrainMeshQueue(target, onError, worker);
    queue.setChunk(0, 0, new ArrayBuffer(1));
    queue.updateCamera(camera);
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[0].requestId,
      geometry,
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
    const queue = new TerrainMeshQueue(target, onError, worker);
    queue.setChunk(0, 0, new ArrayBuffer(1));
    queue.updateCamera(camera);
    worker.reply({
      t: "mesh",
      requestId: builds(worker)[0].requestId,
      geometry,
    });
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "material creation failed" }),
    );
    expect(worker.terminated).toBe(true);
  });
});
