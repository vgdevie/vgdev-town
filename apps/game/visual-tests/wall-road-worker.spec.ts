import { expect, test } from "@playwright/test";
import { GAME_CONSTANTS } from "../../../packages/shared/constants";
import { openSourceHarness } from "./source-harness";

test("mesh worker transfers persistent vegetation suppression @walls", async ({
  page,
}) => {
  await openSourceHarness(page);
  const masks = await page.evaluate(
    async ({ side, maskBytes, v2 }) => {
      const url = "/src/streaming/chunk-fixture.ts";
      const { encodeChunkFixture } = await import(url);
      const worker = new Worker("/src/streaming/mesh-worker.ts?worker_file&type=module", {
        type: "module",
      });
      const bounds = { minX: 0, minZ: 0, maxX: side - 1, maxZ: side - 1 };
      worker.postMessage({ t: "configure", bounds });
      let requestId = 0;
      const build = async (suppressed: boolean, version?: number) => {
        const buffer = await encodeChunkFixture(
          0,
          0,
          (x: number, z: number) => ({
            corners: [0, 0, 0, 0],
            surface: 0,
            water: false,
            vegetationSuppressed: suppressed && x === 0 && z === 0,
          }),
          version,
        );
        const buildingMask = new ArrayBuffer(maskBytes);
        worker.postMessage({ t: "store", cx: 0, cz: 0, buffer, buildingMask }, [
          buffer,
          buildingMask,
        ]);
        const id = requestId++;
        const result = new Promise<number[]>((resolve, reject) => {
          worker.onerror = (event) => reject(new Error(event.message));
          worker.onmessage = (
            event: MessageEvent<
              | {
                  t: "mesh";
                  requestId: number;
                  geometry: { vegetationSuppression: Uint8Array };
                }
              | { t: "error"; message: string }
            >,
          ) => {
            if (event.data.t === "error") reject(new Error(event.data.message));
            else if (event.data.requestId === id)
              resolve([...event.data.geometry.vegetationSuppression]);
          };
        });
        worker.postMessage({ t: "build", cx: 0, cz: 0, requestId: id });
        return result;
      };
      try {
        return [
          await build(false),
          await build(true),
          await build(false),
          await build(false, v2),
        ];
      } finally {
        worker.terminate();
      }
    },
    {
      side: GAME_CONSTANTS.grid.tilesPerChunkEdge,
      maskBytes: Math.ceil(GAME_CONSTANTS.grid.tilesPerChunkEdge ** 2 / 8),
      v2: GAME_CONSTANTS.worldFormat.edgeOverridesChunkVersion,
    },
  );
  expect(masks[0].every((value) => value === 0)).toBe(true);
  expect(masks[1][0]).toBe(1);
  expect(masks[1].slice(1).every((value) => value === 0)).toBe(true);
  expect(masks[2].every((value) => value === 0)).toBe(true);
  expect(masks[3].every((value) => value === 0)).toBe(true);
});

test("road changes rebuild wall context across a chunk seam @walls", async ({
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
      await edit({
        t: "building.place",
        assetId: "core:building/test",
        size: [1, 1],
        origin: [16, 0],
        rotation: 0,
        terrace: "none",
      });
      const building = await color();
      await edit({ t: "undo" });
      const buildingUndone = await color();
      await edit({ t: "redo" });
      const buildingRedone = await color();
      await edit({ t: "water.paint", tiles: [[15, 0]], add: true });
      const buildingWater = await color();
      await edit({
        t: "edge.override",
        tile: [15, 0],
        edge: "east",
        wallType: "cliff",
      });
      const buildingOverride = await color();
      await edit({
        t: "edge.override",
        tile: [15, 0],
        edge: "east",
        wallType: "auto",
      });
      await edit({ t: "water.paint", tiles: [[15, 0]], add: false });
      await edit({ t: "building.remove", tile: [16, 0] });
      const buildingRemoved = await color();
      return {
        cliff,
        road,
        undone,
        redone,
        water,
        override,
        removed,
        building,
        buildingUndone,
        buildingRedone,
        buildingWater,
        buildingOverride,
        buildingRemoved,
      };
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
    [result.building, GAME_CONSTANTS.terrain.wallRetainingTint],
    [result.buildingWater, GAME_CONSTANTS.terrain.wallQuayTint],
    [result.buildingOverride, GAME_CONSTANTS.terrain.wallCliffTint],
  ]) {
    expected.forEach((value, index) =>
      expect(actual[index]).toBeCloseTo(value),
    );
  }
  expect(result.undone).toEqual(result.cliff);
  expect(result.redone).toEqual(result.road);
  expect(result.removed).toEqual(result.cliff);
  expect(result.buildingUndone).toEqual(result.cliff);
  expect(result.buildingRedone).toEqual(result.building);
  expect(result.buildingRemoved).toEqual(result.cliff);
});

test("building masks and history survive chunk reload and export @walls", async ({
  page,
}) => {
  await openSourceHarness(page);
  const result = await page.evaluate(async () => {
    const moduleUrl = "/src/bridge/simulation-client.ts";
    const { SimulationClient } = await import(moduleUrl);
    const client = new SimulationClient();
    const bounds = { minX: -16, minZ: -16, maxX: 15, maxZ: 15 };
    const source = {
      kind: "generated",
      seed: "0",
      preset: "plain",
      seaLevelSteps: -20,
    };
    const coordinates = [
      [-1, -1],
      [0, -1],
      [-1, 0],
      [0, 0],
    ];
    const masks = new Map<string, number[]>();
    let loadedResolve: (() => void) | undefined;
    let loaded = new Promise<void>((resolve) => {
      loadedResolve = resolve;
    });
    const failure = new Promise<never>((_, reject) => client.onError(reject));
    client.onChunkData(
      (message: { cx: number; cz: number; buffers: ArrayBuffer[] }) => {
        masks.set(`${message.cx},${message.cz}`, [
          ...new Uint8Array(message.buffers[1]),
        ]);
        if (masks.size === coordinates.length) loadedResolve?.();
      },
    );
    const load = async (reversed = false) => {
      masks.clear();
      loaded = new Promise<void>((resolve) => {
        loadedResolve = resolve;
      });
      client.sendCommand({
        t: "chunks.want",
        list: (reversed ? [...coordinates].reverse() : coordinates).map(
          ([x, z]) => [x, z, 0],
        ),
      });
      await Promise.race([loaded, failure]);
    };
    const edit = async (command: object) => {
      const delta = new Promise<{ chunks: [number, number, unknown][] }>(
        (resolve) => {
          const unsubscribe = client.onWorldDelta(
            (message: { chunks: [number, number, unknown][] }) => {
              unsubscribe();
              resolve(message);
            },
          );
        },
      );
      client.sendCommand(command);
      return Promise.race([delta, failure]);
    };
    const occupied = (x: number, z: number) => {
      const cx = Math.floor(x / 16);
      const cz = Math.floor(z / 16);
      const index = (z - cz * 16) * 16 + (x - cx * 16);
      const mask = masks.get(`${cx},${cz}`);
      if (!mask) throw new Error("Missing chunk mask.");
      return (mask[Math.floor(index / 8)] & (1 << (index % 8))) !== 0;
    };
    try {
      await client.waitUntilReady();
      await client.initializeWorld({ bounds, source });
      await load();
      await edit({
        t: "terrain.edit",
        op: "flatten",
        area: { kind: "area", min: [-1, -1], max: [1, 1] },
        amount: 0,
        sharp: false,
      });
      const rotations = [];
      let savedMask: boolean[] = [];
      for (let rotation = 0; rotation < 4; rotation++) {
        const delta = await edit({
          t: "building.place",
          assetId: "core:building/test",
          size: [3, 2],
          origin: [-1, -1],
          rotation,
          terrace: "none",
        });
        const state = [-1, 0, 1].flatMap((z) =>
          [-1, 0, 1].map((x) => occupied(x, z)),
        );
        await edit({ t: "undo" });
        const empty = [-1, 0, 1].every((z) =>
          [-1, 0, 1].every((x) => !occupied(x, z)),
        );
        await edit({ t: "redo" });
        const restored = [-1, 0, 1].flatMap((z) =>
          [-1, 0, 1].map((x) => occupied(x, z)),
        );
        rotations.push({ state, empty, restored, chunks: delta.chunks });
        if (rotation !== 3) await edit({ t: "building.remove", tile: [0, 0] });
        else savedMask = restored;
      }
      const saved = await client.exportWorld();
      client.sendCommand({ t: "chunks.release", list: coordinates });
      await load(true);
      const reloaded = [-1, 0, 1].flatMap((z) =>
        [-1, 0, 1].map((x) => occupied(x, z)),
      );
      await client.initializeWorld({
        bounds,
        source: { ...source, savedChunks: saved.chunks },
      });
      await load(true);
      const imported = [-1, 0, 1].flatMap((z) =>
        [-1, 0, 1].map((x) => occupied(x, z)),
      );
      return {
        rotations,
        savedMask,
        reloaded,
        imported,
        savedCount: saved.chunks.length,
      };
    } finally {
      client.dispose();
    }
  });
  for (const [rotation, item] of result.rotations.entries()) {
    const expected = [-1, 0, 1].flatMap((z) =>
      [-1, 0, 1].map(
        (x) => x < (rotation % 2 ? 1 : 2) && z < (rotation % 2 ? 2 : 1),
      ),
    );
    expect(item.state).toEqual(expected);
    expect(item.empty).toBe(true);
    expect(item.restored).toEqual(expected);
    expect(item.chunks).toHaveLength(4);
    expect(
      item.chunks.every(
        (chunk) => Array.isArray(chunk[2]) && chunk[2].includes("buildings"),
      ),
    ).toBe(true);
  }
  expect(result.savedCount).toBeGreaterThan(0);
  expect(result.reloaded).toEqual(result.savedMask);
  expect(result.imported).toEqual(result.savedMask);
});

test("building edits automatically rebuild the neighboring wall mesh @walls", async ({
  page,
}) => {
  await openSourceHarness(page);
  const result = await page.evaluate(async () => {
    const clientUrl = "/src/bridge/simulation-client.ts";
    const queueUrl = "/src/streaming/terrain-mesh-queue.ts";
    const { SimulationClient } = await import(clientUrl);
    const { TerrainMeshQueue } = await import(queueUrl);
    const client = new SimulationClient();
    const bounds = { minX: -16, minZ: -16, maxX: 31, maxZ: 31 };
    const chunks: [number, number][] = [];
    for (let z = -1; z <= 1; z++)
      for (let x = -1; x <= 1; x++) chunks.push([x, z]);
    const counts = new Map<string, number>();
    let walls:
      | { positions: Float32Array; normals: Float32Array; colors: Float32Array }
      | undefined;
    let rejectFailure: ((error: Error) => void) | undefined;
    const failure = new Promise<never>((_, reject) => {
      rejectFailure = reject;
      client.onError(reject);
    });
    const queue = new TerrainMeshQueue(
      {
        set(cx: number, cz: number, geometry: { walls: typeof walls }) {
          const key = `${cx},${cz}`;
          counts.set(key, (counts.get(key) ?? 0) + 1);
          if (cx === 0 && cz === 0) walls = geometry.walls;
        },
        remove() {},
      },
      (error: Error) => rejectFailure?.(error),
      bounds,
    );
    const received = new Set<string>();
    const loaded = new Promise<void>((resolve) => {
      client.onChunkData(
        (message: { cx: number; cz: number; buffers: ArrayBuffer[] }) => {
          queue.setChunk(
            message.cx,
            message.cz,
            message.buffers[0],
            message.cz === 0 && (message.cx === 0 || message.cx === 1),
            message.buffers[1],
          );
          received.add(`${message.cx},${message.cz}`);
          if (received.size === chunks.length) resolve();
        },
      );
    });
    const settle = async () => {
      while (!queue.isIdle()) {
        queue.updateCamera({ x: 0, z: 0, alpha: 0, width: 160, height: 160 });
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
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
      await Promise.race([settle(), failure]);
    };
    const color = () => {
      if (!walls) throw new Error("Missing neighbor wall mesh.");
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
      client.sendCommand({
        t: "chunks.want",
        list: chunks.map(([x, z]) => [x, z, 0]),
      });
      await Promise.race([loaded, failure]);
      await Promise.race([settle(), failure]);
      await edit({
        t: "terrain.edit",
        op: "raise",
        area: { kind: "tile", tile: [15, 0] },
        amount: 2,
        sharp: true,
      });
      const before = color();
      const previousWest = counts.get("0,0") ?? 0;
      const previousEast = counts.get("1,0") ?? 0;
      await edit({
        t: "building.place",
        assetId: "core:building/test",
        size: [1, 1],
        origin: [16, 0],
        rotation: 0,
        terrace: "none",
      });
      return {
        before,
        after: color(),
        westBuilds: (counts.get("0,0") ?? 0) - previousWest,
        eastBuilds: (counts.get("1,0") ?? 0) - previousEast,
      };
    } finally {
      queue.dispose();
      client.dispose();
    }
  });
  GAME_CONSTANTS.terrain.wallCliffTint.forEach((value, index) =>
    expect(result.before[index]).toBeCloseTo(value),
  );
  GAME_CONSTANTS.terrain.wallRetainingTint.forEach((value, index) =>
    expect(result.after[index]).toBeCloseTo(value),
  );
  expect(result.westBuilds).toBeGreaterThan(0);
  expect(result.eastBuilds).toBeGreaterThan(0);
});
