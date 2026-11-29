import { afterEach, expect, it, vi } from "vitest";
import type { WorkerToMainMessage } from "@vgdev/shared";

const source = vi.hoisted(() => ({ fail: false }));
vi.mock("../../../../packages/sim-core/pkg/sim_core.js", () => ({
  default: vi.fn(async () => {}),
  coreVersion: () => "test",
  FlatWorld: class {
    private readonly chunks = new Map<string, number>();
    private readonly undoStack: number[][] = [];
    private readonly redoStack: number[][] = [];
    getChunk(cx: number, cz: number) {
      if (source.fail) throw new Error("source unavailable");
      return new Uint8Array([this.chunks.get(`${cx},${cz}`) ?? 0]);
    }
    releaseChunk() {}
    editTerrain(_operation: number, minX: number, minZ: number) {
      if (source.fail) throw new Error("chunk source failed: missing");
      const cx = Math.floor(minX / 16);
      const cz = Math.floor(minZ / 16);
      const changed = [cx - 1, cz, cx, cz];
      this.undoStack.push(changed);
      this.redoStack.length = 0;
      return this.shift(changed, 1);
    }
    paintWater(tiles: Int32Array, add: boolean) {
      if (source.fail) throw new Error("chunk source failed: missing");
      const cx = Math.floor(tiles[0] / 16);
      const cz = Math.floor(tiles[1] / 16);
      const changed = [cx - 1, cz, cx, cz];
      this.undoStack.push(changed);
      this.redoStack.length = 0;
      return this.shift(changed, add ? 1 : -1);
    }
    undo() {
      const changed = this.undoStack.pop();
      if (!changed) return new Int32Array();
      this.redoStack.push(changed);
      return this.shift(changed, -1);
    }
    redo() {
      const changed = this.redoStack.pop();
      if (!changed) return new Int32Array();
      this.undoStack.push(changed);
      return this.shift(changed, 1);
    }
    private shift(changed: number[], delta: number) {
      for (let index = 0; index < changed.length; index += 2) {
        const key = `${changed[index]},${changed[index + 1]}`;
        this.chunks.set(key, (this.chunks.get(key) ?? 0) + delta);
      }
      return Int32Array.from(changed);
    }
    free() {}
  },
  GeneratedWorld: class {
    constructor(
      private readonly seed: string,
      private readonly preset: string,
      _minX: number,
      _minZ: number,
      _maxX: number,
      _maxZ: number,
      private readonly seaLevelSteps: number,
    ) {}
    private readonly chunks = new Map<string, number>();
    getChunk(cx: number, cz: number) {
      if (source.fail) throw new Error("source unavailable");
      const key = `${cx},${cz}`;
      if (!this.chunks.has(key)) {
        this.chunks.set(
          key,
          Number(BigInt(this.seed) % 100n) +
            (this.preset === "plain" ? 0 : 1) +
            this.seaLevelSteps,
        );
      }
      return new Uint8Array([this.chunks.get(key) ?? 0]);
    }
    releaseChunk(cx: number, cz: number) {
      this.chunks.delete(`${cx},${cz}`);
    }
    editTerrain() {
      return new Int32Array();
    }
    paintWater() {
      return new Int32Array();
    }
    undo() {
      return new Int32Array();
    }
    redo() {
      return new Int32Array();
    }
    putChunk() {}
    free() {}
  },
  echoBuffer: (buffer: Uint8Array) => buffer,
}));

afterEach(() => {
  source.fail = false;
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("initializes generated worlds and rejects invalid generation parameters", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal(
    "postMessage",
    (message: WorkerToMainMessage, transfer: Transferable[] = []) => {
      messages.push(structuredClone(message, { transfer }));
    },
  );
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  if (!listener) throw new Error("Missing message listener.");
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  const bounds = { minX: -64, minZ: -64, maxX: 63, maxZ: 63 };

  send({
    t: "world.init",
    worldId: 0,
    bounds,
    source: {
      kind: "generated",
      seed: "42",
      preset: "coast",
      seaLevelSteps: 0,
    },
  });
  await vi.waitFor(() =>
    expect(messages).toContainEqual({ t: "world.ready", worldId: 0 }),
  );
  send({
    t: "world.command",
    worldId: 0,
    command: { t: "chunks.want", list: [[0, 0, 0]] },
  });
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "chunk.data"),
    ).toHaveLength(1),
  );

  send({
    t: "world.init",
    worldId: 1,
    bounds,
    source: {
      kind: "generated",
      seed: "-1",
      preset: "coast",
      seaLevelSteps: 0,
    },
  });
  send({
    t: "world.init",
    worldId: 2,
    bounds,
    source: {
      kind: "generated",
      seed: "18446744073709551616",
      preset: "unknown",
      seaLevelSteps: 0,
    },
  });
  await vi.waitFor(() =>
    expect(
      messages.filter(
        (message) =>
          message.t === "error" && message.code === "WORLD_INIT_FAILED",
      ),
    ).toHaveLength(2),
  );
});

it("routes water painting and history, validates tiles and reports source errors", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((m) => m.t === "system.ready")).toBe(true),
  );
  if (!listener) throw new Error("Missing message listener.");
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((m) => m.t === "world.ready")).toBe(true),
  );
  const command = (value: unknown) =>
    send({ t: "world.command", worldId: 0, command: value });
  command({ t: "water.paint", tiles: [[0, 0]], add: true });
  await vi.waitFor(() =>
    expect(messages.filter((m) => m.t === "world.delta")).toHaveLength(1),
  );
  command({ t: "undo" });
  command({ t: "redo" });
  await vi.waitFor(() =>
    expect(messages.filter((m) => m.t === "world.delta")).toHaveLength(3),
  );
  command({ t: "water.paint", tiles: [[16, 0]], add: true });
  command({ t: "water.paint", tiles: [[0.5, 0]], add: true });
  source.fail = true;
  command({ t: "water.paint", tiles: [[0, 0]], add: false });
  await vi.waitFor(() =>
    expect(messages.filter((m) => m.t === "error").map((m) => m.code)).toEqual([
      "CHUNK_OUTSIDE_WORLD",
      "UNSUPPORTED_MESSAGE",
      "CHUNK_SOURCE_FAILED",
    ]),
  );
  command({
    t: "road.preview",
    path: [[0, 0]],
    profile: "local_2",
    heightMode: "follow",
    level: 0,
    radius: 2,
  });
  command({
    t: "road.preview",
    path: [[0.5, 0]],
    profile: "local_2",
    heightMode: "follow",
    level: 0,
    radius: 2,
  });
  await vi.waitFor(() =>
    expect(messages.filter((m) => m.t === "error").map((m) => m.code)).toEqual([
      "CHUNK_OUTSIDE_WORLD",
      "UNSUPPORTED_MESSAGE",
      "CHUNK_SOURCE_FAILED",
      "not_implemented",
      "UNSUPPORTED_MESSAGE",
    ]),
  );
  expect(messages.filter((m) => m.t === "world.delta")).toHaveLength(3);
});

it("edits through non-resident neighbours and sends data only for resident chunks", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal(
    "postMessage",
    (message: WorkerToMainMessage, transfer: Transferable[] = []) => {
      messages.push(structuredClone(message, { transfer }));
    },
  );
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  if (!listener) throw new Error("Worker message listener was not registered.");
  listener({
    data: {
      t: "world.init",
      worldId: 0,
      bounds: { minX: -64, minZ: -64, maxX: 63, maxZ: 63 },
      source: { kind: "flat" },
    },
  } as MessageEvent<unknown>);
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  const send = (command: unknown) =>
    listener?.({
      data: { t: "world.command", worldId: 0, command },
    } as MessageEvent<unknown>);
  const sent = (from: number) =>
    messages
      .slice(from)
      .flatMap((message): unknown[] =>
        message.t === "chunk.data"
          ? [[message.cx, message.cz, new Uint8Array(message.buffers[0])[0]]]
          : message.t === "world.delta"
            ? [message.chunks]
            : [],
      );
  const raise = (tile: [number, number]) =>
    send({
      t: "terrain.edit",
      op: "raise",
      area: { kind: "tile", tile },
      amount: 1,
      sharp: false,
    });
  const delta = [
    [-1, 0, ["terrain"]],
    [0, 0, ["terrain"]],
  ];

  send({ t: "chunks.want", list: [[0, 0, 0]] });
  await vi.waitFor(() => expect(sent(0)).toEqual([[0, 0, 0]]));
  let from = messages.length;
  raise([0, 0]);
  await vi.waitFor(() => expect(sent(from)).toEqual([[0, 0, 1], delta]));
  from = messages.length;
  send({ t: "undo" });
  await vi.waitFor(() => expect(sent(from)).toEqual([[0, 0, 0], delta]));
  from = messages.length;
  send({ t: "chunks.want", list: [[-1, 0, 0]] });
  await vi.waitFor(() => expect(sent(from)).toEqual([[-1, 0, 0]]));
  from = messages.length;
  send({ t: "redo" });
  await vi.waitFor(() =>
    expect(sent(from)).toEqual([[-1, 0, 1], [0, 0, 1], delta]),
  );
  from = messages.length;
  send({ t: "undo" });
  send({ t: "undo" });
  await vi.waitFor(() => expect(sent(from)).toHaveLength(3));
  expect(messages.filter((message) => message.t === "error")).toEqual([]);

  from = messages.length;
  send({
    t: "terrain.edit",
    op: "raise",
    area: { kind: "area", min: [0, 0], max: [64, 0] },
    amount: 1,
    sharp: false,
  });
  source.fail = true;
  raise([0, 0]);
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "error").map((m) => m.code),
    ).toEqual(["CHUNK_OUTSIDE_WORLD", "CHUNK_SOURCE_FAILED"]),
  );
  expect(sent(from)).toEqual([]);
});

it.each([128, 1024])(
  "validates world %i, source failures and reinitialization",
  async (size) => {
    const messages: WorkerToMainMessage[] = [];
    let listener: ((event: MessageEvent<unknown>) => void) | undefined;
    vi.stubGlobal(
      "addEventListener",
      (_type: string, handler: typeof listener) => {
        listener = handler;
      },
    );
    vi.stubGlobal(
      "postMessage",
      (message: WorkerToMainMessage, transfer: Transferable[] = []) => {
        messages.push(structuredClone(message, { transfer }));
      },
    );
    await import("./sim-worker");
    await vi.waitFor(() =>
      expect(messages.some((message) => message.t === "system.ready")).toBe(
        true,
      ),
    );
    if (!listener) throw new Error("Missing message listener.");
    const send = (data: unknown) =>
      listener?.({ data } as MessageEvent<unknown>);
    const half = size / 2;
    const bounds = { minX: -half, minZ: -half, maxX: half - 1, maxZ: half - 1 };
    send({ t: "world.init", worldId: 0, bounds, source: { kind: "flat" } });
    await vi.waitFor(() =>
      expect(messages).toContainEqual({ t: "world.ready", worldId: 0 }),
    );
    const edge = half / 16;
    send({
      t: "world.command",
      worldId: 0,
      command: {
        t: "chunks.want",
        list: [
          [-edge, -edge, 0],
          [edge - 1, edge - 1, 0],
          [-edge - 1, 0, 0],
          [edge, 0, 0],
        ],
      },
    });
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.t === "chunk.data")).toHaveLength(2),
    );
    await vi.waitFor(() =>
      expect(
        messages.filter(
          (m) => m.t === "error" && m.code === "CHUNK_OUTSIDE_WORLD",
        ),
      ).toHaveLength(2),
    );
    source.fail = true;
    send({
      t: "world.command",
      worldId: 0,
      command: { t: "chunks.want", list: [[0, 0, 0]] },
    });
    await vi.waitFor(() =>
      expect(
        messages.some(
          (m) => m.t === "error" && m.code === "CHUNK_SOURCE_FAILED",
        ),
      ).toBe(true),
    );
    source.fail = false;
    send({ t: "world.init", worldId: 1, bounds, source: { kind: "imported" } });
    await vi.waitFor(() =>
      expect(
        messages.some((m) => m.t === "error" && m.code === "WORLD_INIT_FAILED"),
      ).toBe(true),
    );
    send({
      t: "world.init",
      worldId: 1,
      bounds: { ...bounds, minX: half },
      source: { kind: "flat" },
    });
    await vi.waitFor(() =>
      expect(
        messages.filter(
          (m) => m.t === "error" && m.code === "WORLD_INIT_FAILED",
        ),
      ).toHaveLength(2),
    );
    send({ t: "world.init", worldId: 1, bounds, source: { kind: "flat" } });
    await vi.waitFor(() =>
      expect(messages).toContainEqual({ t: "world.ready", worldId: 1 }),
    );
    send({
      t: "world.command",
      worldId: 0,
      command: { t: "chunks.want", list: [[0, 0, 0]] },
    });
    await vi.waitFor(() =>
      expect(
        messages.some(
          (m) =>
            m.t === "error" && m.code === "WORLD_NOT_READY" && m.worldId === 0,
        ),
      ).toBe(true),
    );
  },
);
