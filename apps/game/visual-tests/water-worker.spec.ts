import { expect, test } from "@playwright/test";
import { openSourceHarness } from "./source-harness";

test("water edits and history rebuild both sides of a chunk seam @water", async ({
  page,
}) => {
  await openSourceHarness(page);
  const result = await page.evaluate(async () => {
    const moduleUrl = "/src/bridge/simulation-client.ts";
    const { SimulationClient } = await import(moduleUrl);
    const client = new SimulationClient();
    const worker = new Worker("/src/streaming/mesh-worker.ts?worker_file&type=module", {
      type: "module",
    });
    const chunks: [number, number][] = [];
    for (let z = -1; z <= 1; z++) {
      for (let x = -1; x <= 1; x++) chunks.push([x, z]);
    }
    const bounds = { minX: -16, minZ: -16, maxX: 31, maxZ: 31 };
    const loaded = new Set<string>();
    let loadedResolve: (() => void) | undefined;
    const allLoaded = new Promise<void>((resolve) => {
      loadedResolve = resolve;
    });
    let rejectFailure: ((error: Error) => void) | undefined;
    const failure = new Promise<never>((_, reject) => {
      rejectFailure = reject;
      client.onError(reject);
      worker.onerror = (event) => reject(new Error(event.message));
    });
    type Result = { positions: Float32Array; colors: Float32Array };
    const pending = new Map<number, (water: Result) => void>();
    let nextId = 0;
    worker.onmessage = (
      event: MessageEvent<
        | { t: "mesh"; requestId: number; water: Result }
        | { t: "error"; message: string }
      >,
    ) => {
      if (event.data.t === "error") {
        rejectFailure?.(new Error(event.data.message));
        return;
      }
      const resolve = pending.get(event.data.requestId);
      if (!resolve) {
        rejectFailure?.(new Error("Unexpected mesh result."));
        return;
      }
      pending.delete(event.data.requestId);
      resolve(event.data.water);
    };
    const build = (cx: number, cz: number) => {
      const requestId = nextId++;
      const result = new Promise<Result>((resolve) =>
        pending.set(requestId, resolve),
      );
      worker.postMessage({ t: "build", cx, cz, requestId });
      return Promise.race([result, failure]);
    };
    const edit = async (command: object) => {
      const delta = new Promise<void>((resolve) => {
        const unsubscribe = client.onWorldDelta(() => {
          unsubscribe();
          resolve();
        });
      });
      client.sendCommand(command);
      await Promise.race([delta, failure]);
    };
    try {
      await client.waitUntilReady();
      await client.initializeWorld({ bounds, source: { kind: "flat" } });
      worker.postMessage({ t: "configure", bounds });
      client.onChunkData(
        (message: { cx: number; cz: number; buffers: ArrayBuffer[] }) => {
          const buffer = message.buffers[0];
          const buildingMask = message.buffers[1];
          worker.postMessage(
            {
              t: "store",
              cx: message.cx,
              cz: message.cz,
              buffer,
              buildingMask,
            },
            [buffer, buildingMask],
          );
          loaded.add(`${message.cx},${message.cz}`);
          if (loaded.size === chunks.length) loadedResolve?.();
        },
      );
      client.sendCommand({
        t: "chunks.want",
        list: chunks.map(([cx, cz]) => [cx, cz, 0]),
      });
      await Promise.race([allLoaded, failure]);
      await edit({
        t: "water.paint",
        tiles: [
          [15, 0],
          [16, 0],
          [15, 1],
          [16, 1],
        ],
        add: true,
      });
      const west = await build(0, 0);
      const east = await build(1, 0);
      const seam = [
        west.positions[3],
        west.positions[4],
        west.positions[5],
        east.positions[0] + 160,
        east.positions[1],
        east.positions[2],
      ];
      await edit({
        t: "terrain.edit",
        op: "raise",
        area: { kind: "tile", tile: [15, 0] },
        amount: 2,
        sharp: true,
      });
      const countFalls = (water: Result) =>
        [...water.colors].filter(
          (value, index) => index % 4 === 0 && value === -2,
        ).length;
      const changed = countFalls(await build(0, 0));
      await edit({ t: "undo" });
      const undone = countFalls(await build(0, 0));
      await edit({ t: "redo" });
      const redone = countFalls(await build(0, 0));
      await edit({ t: "water.paint", tiles: [[16, 0]], add: false });
      const afterRemoval = await build(1, 0);
      const wetVertices = [...afterRemoval.colors].filter(
        (value, index) => index % 4 === 0 && value > 0,
      ).length;
      return { seam, changed, undone, redone, wetVertices };
    } finally {
      worker.terminate();
      client.dispose();
    }
  });
  expect(result.seam.slice(0, 3)).toEqual(result.seam.slice(3));
  expect(result.changed).toBeGreaterThan(0);
  expect(result.undone).toBe(0);
  expect(result.redone).toBe(result.changed);
  expect(result.wetVertices).toBe(4);
});
