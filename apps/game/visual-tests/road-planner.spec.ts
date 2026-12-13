import { expect, test } from "@playwright/test";
import type { SimWorkerCommand, WorkerToMainMessage } from "@vgdev/shared";
import { openSourceHarness } from "./source-harness";

test("real worker previews, builds, undoes and restores roads @roads", async ({
  page,
}) => {
  await openSourceHarness(page);
  const result = await page.evaluate(async () => {
    const worker = new Worker(
      "/src/bridge/sim-worker.ts?worker_file&type=module",
      {
        type: "module",
      },
    );
    let worldId = 0;
    const seen: string[] = [];
    worker.addEventListener(
      "message",
      (event: MessageEvent<WorkerToMainMessage>) => seen.push(event.data.t),
    );
    function waitFor<T extends WorkerToMainMessage["t"]>(
      type: T,
    ): Promise<Extract<WorkerToMainMessage, { t: T }>> {
      return new Promise((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timeout);
          worker.removeEventListener("message", onMessage);
          worker.removeEventListener("error", onError);
        };
        const timeout = setTimeout(() => {
          cleanup();
          reject(
            new Error(
              `Timed out waiting for ${type}; received ${seen.join(", ")}`,
            ),
          );
        }, 10_000);
        const onMessage = (event: MessageEvent<WorkerToMainMessage>) => {
          if (event.data.t === type) {
            cleanup();
            resolve(event.data as Extract<WorkerToMainMessage, { t: T }>);
          } else if (event.data.t === "error") {
            cleanup();
            reject(new Error(`${event.data.code}: ${event.data.message}`));
          }
        };
        const onError = (event: ErrorEvent) => {
          cleanup();
          reject(
            new Error(
              `${event.message} at ${event.filename}:${event.lineno}; received ${seen.join(", ")}`,
            ),
          );
        };
        worker.addEventListener("message", onMessage);
        worker.addEventListener("error", onError);
      });
    }
    const send = (command: SimWorkerCommand) => {
      worker.postMessage({ t: "world.command", worldId, command });
    };
    const request = <T extends WorkerToMainMessage["t"]>(
      type: T,
      command: SimWorkerCommand,
    ) => {
      const response = waitFor(type);
      send(command);
      return response;
    };
    const sameBytes = (left: ArrayBuffer, right: ArrayBuffer) => {
      const a = new Uint8Array(left);
      const b = new Uint8Array(right);
      return a.length === b.length && a.every((value, i) => value === b[i]);
    };
    const edit = async (command: SimWorkerCommand) => {
      const chunk = waitFor("chunk.data");
      const delta = waitFor("world.delta");
      send(command);
      const [data, change] = await Promise.all([chunk, delta]);
      return { buffer: data.buffers[0], chunks: change.chunks };
    };

    try {
      await waitFor("system.ready");
      const flatReady = waitFor("world.ready");
      worker.postMessage({
        t: "world.init",
        worldId,
        bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
        source: { kind: "flat" },
      });
      await flatReady;
      const original = await request("chunk.data", {
        t: "chunks.want",
        list: [[0, 0, 0]],
      });
      const path = [
        [2, 1],
        [2, 7],
        [7, 7],
        [7, 12],
      ] as const;
      const options = {
        path,
        profile: "regional",
        heightMode: "follow",
        level: 0,
      } as const;
      const preview = await request("preview", {
        t: "road.preview",
        ...options,
      });
      const built = await edit({ t: "road.build", ...options });
      const builtPreview = await request("preview", {
        t: "road.preview",
        ...options,
      });
      const undone = await edit({ t: "undo" });
      const redone = await edit({ t: "redo" });

      const wet = await edit({
        t: "water.paint",
        tiles: [[12, 12]],
        add: true,
      });
      // Automatic bridges can span water; an invalid level must still reject atomically.
      const wetOptions = {
        path: [
          [12, 12],
          [12, 14],
        ],
        profile: "street",
        heightMode: "fixed",
        level: -1,
      } as const;
      const wetPreview = await request("preview", {
        t: "road.preview",
        ...wetOptions,
      });
      const wetBuildError = await request("error", {
        t: "road.build",
        ...wetOptions,
      });
      const afterRejected = await request("chunk.data", {
        t: "chunks.want",
        list: [[0, 0, 0]],
      });
      const outside = await request("preview", {
        t: "road.preview",
        path: [
          [-17, 0],
          [0, 0],
        ],
        profile: "street",
        heightMode: "follow",
        level: 0,
      });

      const highwayOptions = {
        profile: "highway",
        startLevel: 0,
        endLevel: 0,
        constantHeight: false,
        join: false,
      } as const;
      await edit({
        t: "road.build",
        ...highwayOptions,
        path: [
          [10, 2],
          [10, 8],
        ],
      });
      const highwayPair = await edit({
        t: "road.build",
        ...highwayOptions,
        path: [
          [11, 8],
          [11, 2],
        ],
      });
      const joinPath = [
        [13, 5],
        [10, 5],
      ] as const;
      const joinOptions = {
        ...highwayOptions,
        profile: "street",
        join: true,
      } as const;
      const joinRulers = await request("road.rulers.result", {
        t: "road.rulers",
        requestId: 8,
        start: joinPath[0],
        ...joinOptions,
      });
      const joinPreview = await request("preview", {
        t: "road.preview",
        path: joinPath,
        ...joinOptions,
      });
      const joinError = await request("error", {
        t: "road.build",
        path: joinPath,
        ...joinOptions,
      });
      const afterJoinRejected = await request("chunk.data", {
        t: "chunks.want",
        list: [[0, 0, 0]],
      });

      worldId += 1;
      const generatedReady = waitFor("world.ready");
      const bounds = { minX: -64, minZ: -64, maxX: 63, maxZ: 63 };
      const source = {
        kind: "generated",
        seed: "0",
        preset: "plain",
        seaLevelSteps: 0,
      } as const;
      worker.postMessage({ t: "world.init", worldId, bounds, source });
      await generatedReady;
      const generatedRulers = await request("road.rulers.result", {
        t: "road.rulers",
        requestId: 7,
        start: [0, 0],
        profile: "street",
        startLevel: 0,
        endLevel: 0,
        constantHeight: false,
        join: false,
      });
      const ring = await request("chunk.data", {
        t: "chunks.want",
        list: [[-5, 0, 0]],
      });
      const ringErrors = [];
      for (const command of [
        { t: "water.paint", tiles: [[-65, 0]], add: true },
        {
          t: "terrain.edit",
          op: "raise",
          area: { kind: "tile", tile: [-65, 0] },
          amount: 1,
          sharp: false,
        },
        {
          t: "road.build",
          path: [
            [-64, 0],
            [-65, 0],
          ],
          profile: "street",
          startLevel: 0,
          endLevel: 0,
          constantHeight: false,
          join: false,
        },
        {
          t: "building.place",
          assetId: "core:building/test",
          size: [1, 1],
          origin: [-65, 0],
          rotation: 0,
          terrace: "none",
        },
        { t: "building.remove", tile: [-65, 0] },
        { t: "demolish.area", min: [-65, 0], max: [-65, 0] },
        { t: "debug.marker.remove", tile: [-65, 0] },
      ] satisfies SimWorkerCommand[]) {
        const error = await request("error", command);
        ringErrors.push({ code: error.code, reason: error.reason?.code });
      }
      const generatedOptions = {
        path: [
          [-32, -32],
          [-32, -30],
        ],
        profile: "street",
        heightMode: "follow",
        level: 0,
      } as const;
      const generatedPreview = await request("preview", {
        t: "road.preview",
        ...generatedOptions,
      });
      const generatedDelta = waitFor("world.delta");
      send({ t: "road.build", ...generatedOptions });
      await generatedDelta;
      const saved = await request("world.export-result", {
        t: "world.export",
        requestId: 1,
      });

      worldId += 1;
      const restoredReady = waitFor("world.ready");
      worker.postMessage({
        t: "world.init",
        worldId,
        bounds,
        source: { ...source, savedChunks: saved.chunks },
      });
      await restoredReady;
      const restoredPreview = await request("preview", {
        t: "road.preview",
        ...generatedOptions,
      });
      const restored = await request("world.export-result", {
        t: "world.export",
        requestId: 2,
      });
      const restoredRing = await request("chunk.data", {
        t: "chunks.want",
        list: [[-5, 0, 0]],
      });
      return {
        preview: preview.result,
        builtPreview: builtPreview.result,
        changed: !sameBytes(original.buffers[0], built.buffer),
        undone: sameBytes(original.buffers[0], undone.buffer),
        redone: sameBytes(built.buffer, redone.buffer),
        roadKinds: built.chunks.map((chunk) => chunk[2]),
        wetPreview: wetPreview.result,
        wetBuildError: wetBuildError.code,
        rejectedUnchanged: sameBytes(wet.buffer, afterRejected.buffers[0]),
        outside: outside.result,
        oppositeJoin: {
          rulerTiles: joinRulers.directions.find(
            ({ dx, dz }) => dx === -1 && dz === 0,
          )?.tiles,
          preview: joinPreview.result,
          error: { code: joinError.code, reason: joinError.reason },
          unchanged: sameBytes(
            highwayPair.buffer,
            afterJoinRejected.buffers[0],
          ),
        },
        generatedPreview: generatedPreview.result,
        restoredPreview: restoredPreview.result,
        savedChunkCount: saved.chunks.length,
        restoredChunkCount: restored.chunks.length,
        generatedRulers,
        ringErrors,
        ringRestored: sameBytes(ring.buffers[0], restoredRing.buffers[0]),
        savedOnlyPlayable: saved.chunks.every(
          ({ cx, cz }) => cx >= -4 && cx < 4 && cz >= -4 && cz < 4,
        ),
      };
    } finally {
      worker.terminate();
    }
  });

  expect(result.preview.status).toBe("green");
  expect(result.preview.pieces.length).toBeGreaterThan(2);
  expect(result.builtPreview).toEqual(result.preview);
  expect(result.changed).toBe(true);
  expect(result.undone).toBe(true);
  expect(result.redone).toBe(true);
  expect(result.roadKinds).toEqual([["roads", "terrain"]]);
  expect(result.wetPreview.status).toBe("red");
  expect(result.wetPreview.reasons[0].code).toBe("level_out_of_range");
  expect(result.wetBuildError).toBe("COMMAND_REJECTED");
  expect(result.rejectedUnchanged).toBe(true);
  expect(result.outside.status).toBe("red");
  expect(result.outside.reasons[0].code).toBe("outside_world");
  // Rulers only estimate terrain; exact planning rejects the opposite join.
  expect(result.oppositeJoin.rulerTiles).toContainEqual({
    tile: [10, 5],
    class: "flat",
  });
  const oppositeJoinReason = {
    code: "highway_opposite_join",
    tiles: [[10, 5]],
  };
  expect(result.oppositeJoin.preview).toMatchObject({
    status: "red",
    reasons: [oppositeJoinReason],
  });
  expect(result.oppositeJoin.error).toEqual({
    code: "COMMAND_REJECTED",
    reason: oppositeJoinReason,
  });
  expect(result.oppositeJoin.unchanged).toBe(true);
  expect(result.generatedPreview.status).toBe("green");
  expect(result.restoredPreview).toEqual(result.generatedPreview);
  expect(result.savedChunkCount).toBeGreaterThan(0);
  expect(result.restoredChunkCount).toBe(result.savedChunkCount);
  expect(result.generatedRulers.startOk).toBe(true);
  expect(result.generatedRulers.directions).toHaveLength(8);
  expect(result.ringErrors).toEqual(
    Array(7).fill({ code: "COMMAND_REJECTED", reason: "fog_ring_locked" }),
  );
  expect(result.ringRestored).toBe(true);
  expect(result.savedOnlyPlayable).toBe(true);
});
