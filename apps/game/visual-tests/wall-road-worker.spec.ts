import { expect, test } from "@playwright/test";
import { GAME_CONSTANTS } from "../../../packages/shared/constants";

test("road changes rebuild wall context across a chunk seam", async ({
  page,
}) => {
  await page.goto("/?test=grid_basic");
  const result = await page.evaluate(async () => {
    const moduleUrl = "/src/bridge/simulation-client.ts";
    const { SimulationClient } = await import(moduleUrl);
    const client = new SimulationClient();
    const worker = new Worker("/src/streaming/mesh-worker.ts", {
      type: "module",
    });
    const chunks: [number, number][] = [];
    for (let z = -1; z <= 1; z++)
      for (let x = -1; x <= 1; x++) chunks.push([x, z]);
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
    type Walls = {
      positions: Float32Array;
      normals: Float32Array;
      colors: Float32Array;
    };
    const pending = new Map<number, (walls: Walls) => void>();
    let nextId = 0;
    worker.onmessage = (
      event: MessageEvent<
        | { t: "mesh"; requestId: number; geometry: { walls: Walls } }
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
      resolve(event.data.geometry.walls);
    };
    const build = () => {
      const requestId = nextId++;
      const result = new Promise<Walls>((resolve) =>
        pending.set(requestId, resolve),
      );
      worker.postMessage({ t: "build", cx: 0, cz: 0, requestId });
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
    const color = async () => {
      const walls = await build();
      for (let i = 0; i < walls.positions.length / 3; i++) {
        if (
          walls.positions[i * 3] === 160 &&
          walls.positions[i * 3 + 2] === 0 &&
          walls.positions[i * 3 + 1] === 6.25 &&
          walls.normals[i * 3] === 1
        )
          return [...walls.colors.slice(i * 4, i * 4 + 3)];
      }
      throw new Error("Missing seam wall face.");
    };
    try {
      await client.waitUntilReady();
      await client.initializeWorld({ bounds, source: { kind: "flat" } });
      worker.postMessage({ t: "configure", bounds });
      client.onChunkData(
        (message: { cx: number; cz: number; buffers: ArrayBuffer[] }) => {
          const buffer = message.buffers[0];
          worker.postMessage(
            { t: "store", cx: message.cx, cz: message.cz, buffer },
            [buffer],
          );
          loaded.add(`${message.cx},${message.cz}`);
          if (loaded.size === chunks.length) loadedResolve?.();
        },
      );
      client.sendCommand({
        t: "chunks.want",
        list: chunks.map(([x, z]) => [x, z, 0]),
      });
      await Promise.race([allLoaded, failure]);
      await edit({
        t: "terrain.edit",
        op: "raise",
        area: { kind: "tile", tile: [15, 0] },
        amount: 2,
        sharp: true,
      });
      const cliff = await color();
      await edit({
        t: "road.build",
        path: [
          [16, 0],
          [16, 1],
        ],
        profile: "street",
        heightMode: "follow",
        level: 0,
      });
      const road = await color();
      await edit({ t: "undo" });
      const undone = await color();
      await edit({ t: "redo" });
      const redone = await color();
      await edit({ t: "water.paint", tiles: [[15, 0]], add: true });
      const water = await color();
      await edit({
        t: "edge.override",
        tile: [15, 0],
        edge: "east",
        wallType: "cliff",
      });
      const override = await color();
      await edit({
        t: "edge.override",
        tile: [15, 0],
        edge: "east",
        wallType: "auto",
      });
      await edit({ t: "water.paint", tiles: [[15, 0]], add: false });
      await edit({
        t: "road.remove",
        tiles: [
          [16, 0],
          [16, 1],
        ],
      });
      const removed = await color();
      return { cliff, road, undone, redone, water, override, removed };
    } finally {
      worker.terminate();
      client.dispose();
    }
  });
  for (const [actual, expected] of [
    [result.cliff, GAME_CONSTANTS.terrain.wallCliffTint],
    [result.road, GAME_CONSTANTS.terrain.wallRetainingTint],
    [result.water, GAME_CONSTANTS.terrain.wallQuayTint],
    [result.override, GAME_CONSTANTS.terrain.wallCliffTint],
  ]) {
    expected.forEach((value, index) =>
      expect(actual[index]).toBeCloseTo(value),
    );
  }
  expect(result.undone).toEqual(result.cliff);
  expect(result.redone).toEqual(result.road);
  expect(result.removed).toEqual(result.cliff);
});
