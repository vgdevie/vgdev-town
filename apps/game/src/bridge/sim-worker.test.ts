import { afterEach, expect, it, vi } from "vitest";
import type { WorkerToMainMessage } from "@vgdev/shared";

const source = vi.hoisted(() => ({ fail: false }));
vi.mock("../../../../packages/sim-core/pkg/sim_core.js", () => ({
  default: vi.fn(async () => {}),
  coreVersion: () => "test",
  FlatWorld: class {
    private readonly chunks = new Map<string, Uint8Array>();
    getChunk(cx: number, cz: number) {
      if (source.fail) throw new Error("source unavailable");
      return this.chunks.get(`${cx},${cz}`)?.slice() ?? new Uint8Array([0]);
    }
    putChunk(cx: number, cz: number, data: Uint8Array) {
      this.chunks.set(`${cx},${cz}`, data.slice());
    }
    releaseChunk() {}
    free() {}
  },
  editChunk: (encoded: Uint8Array) => new Uint8Array([encoded[0] + 1]),
  echoBuffer: (buffer: Uint8Array) => buffer,
}));

afterEach(() => {
  source.fail = false;
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("retains chunk data across transfers, edits, undo and repeated requests", async () => {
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
  const terrain = () =>
    messages
      .filter((message) => message.t === "chunk.data")
      .map((message) => [...new Uint8Array(message.buffers[0])]);

  send({ t: "chunks.want", list: [[0, 0, 0]] });
  await vi.waitFor(() => expect(terrain()).toEqual([[0]]));
  send({ t: "chunks.want", list: [[0, 0, 0]] });
  await vi.waitFor(() => expect(terrain()).toEqual([[0], [0]]));
  send({
    t: "terrain.edit",
    op: "raise",
    area: { kind: "tile", tile: [0, 0] },
    amount: 1,
    sharp: false,
  });
  await vi.waitFor(() => expect(terrain()).toEqual([[0], [0], [1]]));
  send({ t: "undo" });
  await vi.waitFor(() => expect(terrain()).toEqual([[0], [0], [1], [0]]));
  send({ t: "chunks.want", list: [[0, 0, 0]] });
  await vi.waitFor(() => expect(terrain()).toEqual([[0], [0], [1], [0], [0]]));
  send({ t: "redo" });
  await vi.waitFor(() => expect(terrain().at(-1)).toEqual([1]));
  send({ t: "chunks.release", list: [[0, 0]] });
  send({ t: "chunks.want", list: [[1, 0, 0]] });
  await vi.waitFor(() => expect(terrain().at(-1)).toEqual([0]));
  send({
    t: "terrain.edit",
    op: "raise",
    area: { kind: "tile", tile: [16, 0] },
    amount: 1,
    sharp: false,
  });
  await vi.waitFor(() => expect(terrain().at(-1)).toEqual([1]));
  const beforeUndo = messages.length;
  send({ t: "undo" });
  await vi.waitFor(() => expect(messages.length).toBeGreaterThan(beforeUndo));
  const changed = messages
    .slice(beforeUndo)
    .filter((message) => message.t === "chunk.data");
  expect(changed).toHaveLength(1);
  expect(changed[0]).toMatchObject({ cx: 1, cz: 0 });
  expect(terrain().at(-1)).toEqual([0]);
  send({ t: "chunks.want", list: [[0, 0, 0]] });
  await vi.waitFor(() => expect(terrain().at(-1)).toEqual([1]));
  expect(messages.filter((message) => message.t === "error")).toEqual([]);

  const beforeRejectedEdit = terrain().length;
  send({
    t: "terrain.edit",
    op: "raise",
    area: { kind: "area", min: [0, 0], max: [32, 0] },
    amount: 1,
    sharp: false,
  });
  await vi.waitFor(() =>
    expect(messages.filter((message) => message.t === "error")).toHaveLength(1),
  );
  expect(terrain()).toHaveLength(beforeRejectedEdit);
  send({
    t: "chunks.want",
    list: [
      [0, 0, 0],
      [1, 0, 0],
    ],
  });
  await vi.waitFor(() => expect(terrain().slice(-2)).toEqual([[1], [0]]));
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
