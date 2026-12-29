import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GAME_CONSTANTS,
  type MainToSimWorkerMessage,
  type WorkerToMainMessage,
} from "@vgdev/shared";
import { SimulationClient, SimulationError } from "./simulation-client";

class FakeWorker {
  readonly postedMessages: MainToSimWorkerMessage[] = [];
  terminated = false;
  private messageListener:
    ((event: MessageEvent<WorkerToMainMessage>) => void) | undefined;
  private errorListener: ((event: ErrorEvent) => void) | undefined;

  addEventListener(
    type: "message",
    listener: (event: MessageEvent<WorkerToMainMessage>) => void,
  ): void;
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  addEventListener(
    type: "messageerror",
    listener: (event: MessageEvent) => void,
  ): void;
  addEventListener(
    type: "message" | "error" | "messageerror",
    listener:
      | ((event: MessageEvent<WorkerToMainMessage>) => void)
      | ((event: ErrorEvent) => void)
      | ((event: MessageEvent) => void),
  ): void {
    if (type === "message") {
      this.messageListener = listener as (
        event: MessageEvent<WorkerToMainMessage>,
      ) => void;
    } else if (type === "error") {
      this.errorListener = listener as (event: ErrorEvent) => void;
    }
  }

  postMessage(
    message: MainToSimWorkerMessage,
    transfer: Transferable[] = [],
  ): void {
    this.postedMessages.push(structuredClone(message, { transfer }));
  }

  terminate(): void {
    this.terminated = true;
  }

  send(message: WorkerToMainMessage): void {
    this.messageListener?.(
      new MessageEvent<WorkerToMainMessage>("message", { data: message }),
    );
  }

  fail(message: string): void {
    this.errorListener?.({ message } as ErrorEvent);
  }
}

async function initialize(
  client: SimulationClient,
  worker: FakeWorker,
): Promise<void> {
  const initializing = client.initializeWorld({
    bounds: { minX: -64, minZ: -64, maxX: 63, maxZ: 63 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(
      worker.postedMessages.some((message) => message.t === "world.init"),
    ).toBe(true),
  );
  worker.send({
    t: "world.ready",
    worldId: 0,
    history: { canUndo: false, canRedo: false },
  });
  await initializing;
}

describe("SimulationClient", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("forwards and unsubscribes lane overlay data only after world initialization", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    const received = vi.fn();
    const unsubscribe = client.onDebugLanes(received);
    const message = { t: "debug.lanes.data", buffers: [] } as const;
    worker.send({ t: "debug.lanes.data", buffers: [] });
    expect(received).not.toHaveBeenCalled();
    worker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await client.waitUntilReady();
    await initialize(client, worker);
    worker.send({ ...message, buffers: [] });
    expect(received).toHaveBeenCalledTimes(1);
    unsubscribe();
    worker.send({ ...message, buffers: [] });
    expect(received).toHaveBeenCalledTimes(1);
    client.dispose();
  });

  it("forwards vehicle frames only for an initialized world", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    const received = vi.fn();
    const unsubscribe = client.onVehicleFrame(received);
    const message = {
      t: "vehicles.frame",
      tick: 1,
      count: 1,
      gameTimeSeconds: 0,
      buffer: new ArrayBuffer(
        GAME_CONSTANTS.traffic.vehicleFrameComponents *
          Float64Array.BYTES_PER_ELEMENT,
      ),
      vehicleIds: new BigUint64Array([1n]),
    } as const;
    worker.send(message);
    expect(received).not.toHaveBeenCalled();

    worker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await client.waitUntilReady();
    await initialize(client, worker);
    worker.send(message);
    expect(received).toHaveBeenCalledWith(message);

    unsubscribe();
    worker.send(message);
    expect(received).toHaveBeenCalledTimes(1);
    client.dispose();
  });

  it("forwards demolition results only for the current initialized world", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await client.waitUntilReady();
    await initialize(client, worker);

    const received = vi.fn();
    const unsubscribe = client.onDemolishResult(received);
    const result = {
      t: "demolish.result",
      worldId: 0,
      removed: {
        roadPieces: 1,
        buildings: 0,
        props: 2,
        markers: 0,
        edgeOverrides: 1,
      },
    } as const;
    worker.send({ ...result, worldId: 1 });
    expect(received).not.toHaveBeenCalled();
    worker.send(result);
    expect(received).toHaveBeenCalledWith(result);
    unsubscribe();
    worker.send(result);
    expect(received).toHaveBeenCalledTimes(1);
    client.dispose();
  });

  it("resolves ping with the version and worker timestamp", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    const ready = client.waitUntilReady();
    worker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await ready;

    const pongPromise = client.ping();
    await vi.waitFor(() => expect(worker.postedMessages).toHaveLength(1));
    const ping = worker.postedMessages[0];
    expect(ping?.t).toBe("system.ping");
    if (ping?.t !== "system.ping") {
      throw new Error("Expected a ping request.");
    }
    worker.send({
      t: "system.pong",
      requestId: ping.requestId,
      coreVersion: "0.1.0",
      timestampMs: 123,
    });

    await expect(pongPromise).resolves.toMatchObject({
      coreVersion: "0.1.0",
      timestampMs: 123,
    });
    client.dispose();
  });

  it("transfers ArrayBuffers and resolves with the returned buffer", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    const ready = client.waitUntilReady();
    worker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await ready;

    const source = new Uint8Array([4, 8, 15, 16, 23, 42]).buffer;
    const resultPromise = client.transferBuffer(source);
    await vi.waitFor(() => expect(worker.postedMessages).toHaveLength(1));

    expect(source.byteLength).toBe(0);
    const transfer = worker.postedMessages[0];
    if (transfer?.t !== "system.transfer-test") {
      throw new Error("Expected a buffer transfer request.");
    }
    worker.send({
      t: "system.transfer-result",
      requestId: transfer.requestId,
      buffer: transfer.buffer,
    });

    const result = await resultPromise;
    expect([...new Uint8Array(result)]).toEqual([4, 8, 15, 16, 23, 42]);
    client.dispose();
  });

  it("restarts the worker after a WASM panic", async () => {
    const workers: FakeWorker[] = [];
    const factory = vi.fn(() => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    });
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const client = new SimulationClient(factory);
    const firstReady = client.waitUntilReady();
    const firstWorker = workers[0];
    if (!firstWorker) {
      throw new Error("Expected the initial worker.");
    }
    firstWorker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await firstReady;

    const pendingPing = client.ping();
    await vi.waitFor(() => expect(firstWorker.postedMessages).toHaveLength(1));
    firstWorker.send({
      t: "error",
      code: "WASM_PANIC",
      message: "simulated panic",
    });
    await expect(pendingPing).rejects.toThrow("WASM_PANIC: simulated panic");
    expect(consoleError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "WASM_PANIC: simulated panic" }),
    );
    expect(firstWorker.terminated).toBe(true);
    expect(factory).toHaveBeenCalledTimes(2);

    const secondWorker = workers[1];
    if (!secondWorker) {
      throw new Error("Expected the restarted worker.");
    }
    const secondReady = client.waitUntilReady();
    secondWorker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await expect(secondReady).resolves.toBeUndefined();
    client.dispose();
  });

  it("reports rejected commands without losing the world", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    vi.spyOn(console, "error").mockImplementation(() => {});
    worker.send({ t: "system.ready", coreVersion: "test" });
    await client.waitUntilReady();
    await initialize(client, worker);
    const onError = vi.fn();
    client.onError(onError);

    worker.send({
      t: "error",
      code: "COMMAND_REJECTED",
      message: "invalid edit",
      reason: { code: "edge_without_wall" },
      worldId: 0,
    });
    expect(onError).toHaveBeenCalledOnce();
    const error = onError.mock.calls[0][0];
    expect(error).toBeInstanceOf(SimulationError);
    expect(error).toMatchObject({
      code: "COMMAND_REJECTED",
      reason: { code: "edge_without_wall" },
      fatal: false,
    });
    expect(client.isReady()).toBe(true);
    expect(worker.terminated).toBe(false);
    client.sendCommand({ t: "undo" });
    expect(worker.postedMessages.at(-1)).toEqual({
      t: "world.command",
      worldId: 0,
      command: { t: "undo" },
    });
    client.dispose();
  });

  it("keeps a ready world after a non-panic transfer error", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    vi.spyOn(console, "error").mockImplementation(() => {});
    worker.send({ t: "system.ready", coreVersion: "test" });
    await client.waitUntilReady();
    await initialize(client, worker);
    const onError = vi.fn();
    client.onError(onError);
    const transfer = client.transferBuffer(new ArrayBuffer(4));
    await vi.waitFor(() =>
      expect(
        worker.postedMessages.some(
          (message) => message.t === "system.transfer-test",
        ),
      ).toBe(true),
    );
    worker.send({
      t: "error",
      code: "WASM_INIT_FAILED",
      message: "transfer failed",
    });
    await expect(transfer).rejects.toThrow("transfer failed");
    expect(onError.mock.calls[0][0]).toMatchObject({ fatal: false });
    expect(client.isReady()).toBe(true);
    client.dispose();
  });

  it("reports worker crashes and unavailable worlds as fatal", async () => {
    for (const kind of ["crash", "world-not-ready"] as const) {
      const worker = new FakeWorker();
      const client = new SimulationClient(() => worker);
      vi.spyOn(console, "error").mockImplementation(() => {});
      worker.send({ t: "system.ready", coreVersion: "test" });
      await client.waitUntilReady();
      await initialize(client, worker);
      const onError = vi.fn();
      client.onError(onError);

      if (kind === "crash") {
        worker.fail("disconnected");
      } else {
        worker.send({
          t: "error",
          code: "WORLD_NOT_READY",
          message: "world unavailable",
          worldId: 0,
        });
      }
      expect(onError).toHaveBeenCalledOnce();
      const error = onError.mock.calls[0][0];
      expect(error).toBeInstanceOf(SimulationError);
      expect(error.fatal).toBe(true);
      if (kind === "crash") expect(error.message).toContain("state was lost");
      expect(client.isReady()).toBe(false);
      expect(() => client.sendCommand({ t: "undo" })).toThrow(
        "world is not ready",
      );
      client.dispose();
    }
  });

  it("reports a WASM panic during startup instead of retrying indefinitely", async () => {
    const workers: FakeWorker[] = [];
    vi.spyOn(console, "error").mockImplementation(() => {});
    const client = new SimulationClient(() => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    });
    const ready = client.waitUntilReady();
    workers[0].send({
      t: "error",
      code: "WASM_PANIC",
      message: "startup panic",
    });
    await expect(ready).rejects.toThrow("WASM_PANIC: startup panic");
    expect(workers).toHaveLength(1);
    expect(workers[0].terminated).toBe(true);
    client.dispose();
  });

  it("sends chunk commands and delivers chunk responses", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await client.waitUntilReady();
    await initialize(client, worker);
    const onChunk = vi.fn();
    const unsubscribe = client.onChunkData(onChunk);
    client.sendCommand({ t: "chunks.want", list: [[-1, 2, 0]] });
    expect(worker.postedMessages).toContainEqual({
      t: "world.command",
      worldId: 0,
      command: { t: "chunks.want", list: [[-1, 2, 0]] },
    });

    const data = {
      t: "chunk.data" as const,
      worldId: 0,
      cx: -1,
      cz: 2,
      kinds: [],
      buffers: [],
    };
    worker.send(data);
    expect(onChunk).toHaveBeenCalledWith(data);
    unsubscribe();
    worker.send(data);
    expect(onChunk).toHaveBeenCalledTimes(1);
    client.sendCommand({ t: "chunks.release", list: [[-1, 2]] });
    expect(worker.postedMessages).toContainEqual({
      t: "world.command",
      worldId: 0,
      command: { t: "chunks.release", list: [[-1, 2]] },
    });
    client.dispose();
  });

  it("delivers road previews only for a ready world and supports unsubscribe", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await client.waitUntilReady();
    const onPreview = vi.fn();
    const unsubscribe = client.onRoadPreview(onPreview);
    const result = {
      status: "green" as const,
      reasons: [],
      pieces: [],
      terrainChanges: [],
      bridges: [],
    };
    worker.send({ t: "preview", result });
    expect(onPreview).not.toHaveBeenCalled();
    await initialize(client, worker);
    worker.send({ t: "preview", result });
    expect(onPreview).toHaveBeenCalledOnce();
    expect(onPreview).toHaveBeenCalledWith(result);
    unsubscribe();
    worker.send({ t: "preview", result });
    expect(onPreview).toHaveBeenCalledOnce();
    client.dispose();
  });

  it("delivers world deltas to listeners", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await client.waitUntilReady();
    await initialize(client, worker);
    const listener = vi.fn();
    const unsubscribe = client.onWorldDelta(listener);
    const delta = {
      t: "world.delta" as const,
      worldId: 0,
      chunks: [[-1, 2, ["terrain"]] as [-1, 2, string[]]],
    };
    worker.send(delta);
    expect(listener).toHaveBeenCalledWith(delta);
    unsubscribe();
    worker.send(delta);
    expect(listener).toHaveBeenCalledTimes(1);
    client.dispose();
  });

  it("keeps the active marker list and ignores data from another world", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "test" });
    await client.waitUntilReady();
    await initialize(client, worker);
    const markers = [{ x: -1, z: 2, kind: "depot" as const, size: 4 }];
    worker.send({ t: "debug.markers.data", worldId: 0, tripMarkers: markers });
    const listener = vi.fn();
    const unsubscribe = client.onDebugMarkers(listener);
    expect(listener).toHaveBeenLastCalledWith(markers);
    worker.send({ t: "debug.markers.data", worldId: 1, tripMarkers: [] });
    expect(listener).toHaveBeenCalledTimes(1);
    client.dispose();
    unsubscribe();
  });

  it("requests and receives a world export", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await client.waitUntilReady();
    await initialize(client, worker);

    const exporting = client.exportWorld();
    await vi.waitFor(() => {
      expect(worker.postedMessages).toContainEqual({
        t: "world.command",
        worldId: 0,
        command: { t: "world.export", requestId: 0 },
      });
    });
    const buffer = new Uint8Array([1, 2, 3]).buffer;
    worker.send({
      t: "world.export-result",
      worldId: 0,
      requestId: 0,
      chunks: [{ cx: 2, cz: -1, buffer }],
      tripMarkers: [],
    });
    await expect(exporting).resolves.toMatchObject({
      chunks: [{ cx: 2, cz: -1, buffer }],
      tripMarkers: [],
    });
    client.dispose();
  });

  it("correlates building previews and commits even when responses arrive out of order", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "test" });
    await client.waitUntilReady();
    await initialize(client, worker);
    const placement = {
      assetId: "core:building/test",
      size: [2, 2],
      origin: [0, 0],
      rotation: 0,
      terrace: "none",
    } as const;
    const preview = client.requestBuilding({
      ...placement,
      t: "building.preview",
    });
    const commit = client.requestBuilding({
      ...placement,
      t: "building.commit",
    });
    await vi.waitFor(() =>
      expect(
        worker.postedMessages.filter(
          (message) =>
            message.t === "world.command" &&
            (message.command.t === "building.preview" ||
              message.command.t === "building.commit"),
        ),
      ).toHaveLength(2),
    );
    worker.send({
      t: "building.result",
      worldId: 0,
      requestId: 1,
      action: "commit",
      result: { valid: false, reason: { code: "footprint_occupied" } },
    });
    worker.send({
      t: "building.result",
      worldId: 0,
      requestId: 0,
      action: "preview",
      result: { valid: true, baseHeight: 3 },
    });
    await expect(preview).resolves.toMatchObject({
      action: "preview",
      result: { valid: true, baseHeight: 3 },
    });
    await expect(commit).resolves.toMatchObject({
      action: "commit",
      result: { valid: false, reason: { code: "footprint_occupied" } },
    });
    client.dispose();
  });

  it("cancels a building preview when the world changes", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "test" });
    await client.waitUntilReady();
    await initialize(client, worker);
    const preview = client.requestBuilding({
      t: "building.preview",
      assetId: "core:building/test",
      size: [1, 1],
      origin: [0, 0],
      rotation: 0,
      terrace: "none",
    });
    const rejected = expect(preview).rejects.toThrow(
      "superseded by a new world",
    );
    await vi.waitFor(() =>
      expect(worker.postedMessages.at(-1)).toMatchObject({
        t: "world.command",
        command: { t: "building.preview" },
      }),
    );
    const nextWorld = client.initializeWorld({
      bounds: { minX: -64, minZ: -64, maxX: 63, maxZ: 63 },
      source: { kind: "flat" },
    });
    await rejected;
    await vi.waitFor(() =>
      expect(worker.postedMessages.at(-1)).toMatchObject({
        t: "world.init",
        worldId: 1,
      }),
    );
    worker.send({
      t: "building.result",
      worldId: 0,
      requestId: 0,
      action: "preview",
      result: { valid: true, baseHeight: 0 },
    });
    worker.send({
      t: "world.ready",
      worldId: 1,
      history: { canUndo: false, canRedo: false },
    });
    await nextWorld;
    expect(client.isReady()).toBe(true);
    client.dispose();
  });

  it("asks for the building over a tile", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await client.waitUntilReady();
    await initialize(client, worker);

    const request = client.getBuilding([3, -4]);
    await vi.waitFor(() => {
      expect(worker.postedMessages.at(-1)).toEqual({
        t: "world.command",
        worldId: 0,
        command: { t: "building.get", tile: [3, -4], requestId: 0 },
      });
    });
    worker.send({
      t: "building.info",
      worldId: 0,
      requestId: 0,
      building: null,
    });
    await expect(request).resolves.toMatchObject({ building: null });
    client.dispose();
  });

  it("requests intersection settings from the active world", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await client.waitUntilReady();
    await initialize(client, worker);

    const request = client.getIntersection([3, -4]);
    await vi.waitFor(() => {
      expect(worker.postedMessages.at(-1)).toEqual({
        t: "world.command",
        worldId: 0,
        command: {
          t: "intersection.get",
          tile: [3, -4],
          requestId: 0,
        },
      });
    });
    worker.send({
      t: "intersection.info",
      worldId: 0,
      requestId: 0,
      crosswalks: true,
      default: true,
    });
    await expect(request).resolves.toMatchObject({
      crosswalks: true,
      default: true,
    });
    client.dispose();
  });

  it("keeps an ordinary inspection miss out of global errors and leaves other requests pending", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "test" });
    await client.waitUntilReady();
    await initialize(client, worker);
    const onError = vi.fn();
    client.onError(onError);
    const request = client.getIntersection([0, 0]);
    const rejected = expect(request).rejects.toMatchObject({
      reason: { code: "not_an_intersection" },
    });
    const ping = client.ping();
    await vi.waitFor(() =>
      expect(worker.postedMessages.at(-1)?.t).toBe("system.ping"),
    );
    worker.send({
      t: "error",
      code: "COMMAND_REJECTED",
      worldId: 0,
      requestId: 0,
      message: "tile is not part of an intersection",
      reason: { code: "not_an_intersection" },
    });
    await rejected;
    expect(onError).not.toHaveBeenCalled();
    worker.send({
      t: "system.pong",
      requestId: 1,
      coreVersion: "test",
      timestampMs: 0,
    });
    await expect(ping).resolves.toMatchObject({ requestId: 1 });
    expect(client.isReady()).toBe(true);
    client.dispose();
  });

  it("can export again after a synchronous send failure", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "test" });
    await client.waitUntilReady();
    await initialize(client, worker);
    vi.spyOn(worker, "postMessage").mockImplementationOnce(() => {
      throw new Error("Unable to send export.");
    });
    await expect(client.exportWorld()).rejects.toThrow(
      "Unable to send export.",
    );

    const exporting = client.exportWorld();
    await vi.waitFor(() =>
      expect(
        worker.postedMessages.some(
          (message) =>
            message.t === "world.command" &&
            message.command.t === "world.export",
        ),
      ).toBe(true),
    );
    worker.send({
      t: "world.export-result",
      worldId: 0,
      requestId: 1,
      chunks: [],
      tripMarkers: [],
    });
    await expect(exporting).resolves.toMatchObject({
      chunks: [],
      tripMarkers: [],
    });
    client.dispose();
  });

  it("forwards history for the active world and clears it on failure", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    const listener = vi.fn();
    const unsubscribe = client.onHistoryState(listener);
    expect(listener).toHaveBeenLastCalledWith(undefined);
    worker.send({ t: "system.ready", coreVersion: "test" });
    await client.waitUntilReady();
    await initialize(client, worker);
    expect(listener).toHaveBeenLastCalledWith({
      canUndo: false,
      canRedo: false,
    });

    worker.send({
      t: "world.history",
      worldId: 0,
      history: { canUndo: true, canRedo: false },
    });
    expect(listener).toHaveBeenLastCalledWith({
      canUndo: true,
      canRedo: false,
    });
    const nextWorld = client.initializeWorld({
      bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
      source: { kind: "flat" },
    });
    await vi.waitFor(() =>
      expect(
        worker.postedMessages.filter((message) => message.t === "world.init"),
      ).toHaveLength(2),
    );
    expect(listener).toHaveBeenLastCalledWith(undefined);
    const calls = listener.mock.calls.length;
    worker.send({
      t: "world.history",
      worldId: 0,
      history: { canUndo: true, canRedo: true },
    });
    worker.send({
      t: "world.ready",
      worldId: 0,
      history: { canUndo: true, canRedo: true },
    });
    expect(listener).toHaveBeenCalledTimes(calls);
    worker.send({
      t: "world.ready",
      worldId: 1,
      history: { canUndo: false, canRedo: false },
    });
    await nextWorld;
    worker.send({
      t: "world.history",
      worldId: 0,
      history: { canUndo: true, canRedo: true },
    });
    expect(listener).toHaveBeenLastCalledWith({
      canUndo: false,
      canRedo: false,
    });

    vi.spyOn(console, "error").mockImplementation(() => {});
    worker.send({
      t: "error",
      code: "WORKER_COMMAND_FAILED",
      message: "rejected",
      worldId: 1,
    });
    expect(listener).toHaveBeenLastCalledWith({
      canUndo: false,
      canRedo: false,
    });
    const invalidMessage = {
      t: "world.history" as const,
      worldId: 1,
      history: { canUndo: "yes", canRedo: false },
    };
    // @ts-expect-error Exercise a malformed Worker payload at runtime.
    worker.send(invalidMessage);
    expect(listener).toHaveBeenLastCalledWith(undefined);
    expect(worker.terminated).toBe(true);
    unsubscribe();
    const finalCalls = listener.mock.calls.length;
    client.dispose();
    expect(listener).toHaveBeenCalledTimes(finalCalls);
  });

  it("rejects stale world responses and reports loss on worker restart", async () => {
    const workers: FakeWorker[] = [];
    const client = new SimulationClient(() => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    });
    const first = workers[0];
    first.send({ t: "system.ready", coreVersion: "test" });
    await client.waitUntilReady();
    await initialize(client, first);
    const onChunk = vi.fn();
    const onError = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => {});
    client.onChunkData(onChunk);
    client.onError(onError);
    const nextWorld = client.initializeWorld({
      bounds: { minX: -512, minZ: -512, maxX: 511, maxZ: 511 },
      source: { kind: "flat" },
    });
    await vi.waitFor(() =>
      expect(
        first.postedMessages.filter((m) => m.t === "world.init"),
      ).toHaveLength(2),
    );
    first.send({
      t: "chunk.data",
      worldId: 0,
      cx: 0,
      cz: 0,
      kinds: [],
      buffers: [],
    });
    first.send({
      t: "world.ready",
      worldId: 0,
      history: { canUndo: true, canRedo: true },
    });
    expect(onChunk).not.toHaveBeenCalled();
    first.send({
      t: "world.ready",
      worldId: 1,
      history: { canUndo: false, canRedo: false },
    });
    await nextWorld;
    first.send({
      t: "chunk.data",
      worldId: 0,
      cx: 0,
      cz: 0,
      kinds: [],
      buffers: [],
    });
    first.send({
      t: "chunk.data",
      worldId: 1,
      cx: 0,
      cz: 0,
      kinds: [],
      buffers: [],
    });
    expect(onChunk).toHaveBeenCalledTimes(1);
    first.send({
      t: "error",
      code: "WASM_PANIC",
      message: "panic",
      worldId: 1,
    });
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0][0]).toMatchObject({
      code: "WASM_PANIC",
      fatal: true,
    });
    expect(
      onError.mock.calls.some(([error]) =>
        error.message.includes("state was lost"),
      ),
    ).toBe(true);
    workers[1].send({ t: "system.ready", coreVersion: "test" });
    expect(client.isReady()).toBe(false);
    expect(() => client.sendCommand({ t: "undo" })).toThrow(
      "world is not ready",
    );
    first.send({
      t: "chunk.data",
      worldId: 1,
      cx: 0,
      cz: 0,
      kinds: [],
      buffers: [],
    });
    expect(onChunk).toHaveBeenCalledTimes(1);
    client.dispose();
  });

  it("rejects failed world initialization", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    vi.spyOn(console, "error").mockImplementation(() => {});
    worker.send({ t: "system.ready", coreVersion: "test" });
    const result = client.initializeWorld({
      bounds: { minX: 1, minZ: 0, maxX: 0, maxZ: 0 },
      source: { kind: "flat" },
    });
    await vi.waitFor(() =>
      expect(worker.postedMessages.some((m) => m.t === "world.init")).toBe(
        true,
      ),
    );
    worker.send({
      t: "error",
      code: "WORLD_INIT_FAILED",
      message: "invalid bounds",
      worldId: 0,
    });
    await expect(result).rejects.toThrow("invalid bounds");
    expect(client.isReady()).toBe(false);
    client.dispose();
  });
});
