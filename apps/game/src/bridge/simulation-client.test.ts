import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  MainToSimWorkerMessage,
  WorkerToMainMessage,
} from "@vgdev/shared";
import { SimulationClient } from "./simulation-client";

class FakeWorker {
  readonly postedMessages: MainToSimWorkerMessage[] = [];
  terminated = false;
  private messageListener:
    ((event: MessageEvent<WorkerToMainMessage>) => void) | undefined;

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
}

describe("SimulationClient", () => {
  afterEach(() => {
    vi.restoreAllMocks();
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

  it("sends chunk commands and delivers chunk responses", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await client.waitUntilReady();
    const onChunk = vi.fn();
    const unsubscribe = client.onChunkData(onChunk);
    client.sendCommand({ t: "chunks.want", list: [[-1, 2, 0]] });
    expect(worker.postedMessages).toContainEqual({
      t: "chunks.want",
      list: [[-1, 2, 0]],
    });
    const data = {
      t: "chunk.data" as const,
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
      t: "chunks.release",
      list: [[-1, 2]],
    });
    client.dispose();
  });

  it("delivers world deltas to listeners", async () => {
    const worker = new FakeWorker();
    const client = new SimulationClient(() => worker);
    worker.send({ t: "system.ready", coreVersion: "0.1.0" });
    await client.waitUntilReady();
    const listener = vi.fn();
    const unsubscribe = client.onWorldDelta(listener);
    const delta = {
      t: "world.delta" as const,
      chunks: [[-1, 2, ["terrain"]] as [-1, 2, string[]]],
    };
    worker.send(delta);
    expect(listener).toHaveBeenCalledWith(delta);
    unsubscribe();
    worker.send(delta);
    expect(listener).toHaveBeenCalledTimes(1);
    client.dispose();
  });
});
