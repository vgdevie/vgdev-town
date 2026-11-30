import { expect, test } from "@playwright/test";
import type { SimWorkerCommand, WorkerToMainMessage } from "@vgdev/shared";

test("real worker previews, builds, undoes and restores roads", async ({
  page,
}) => {
  await page.goto("/?test=road_catalog");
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
          reject(new Error(event.message));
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
        profile: "avenue_4",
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
      const wetOptions = {
        path: [
          [12, 12],
          [12, 14],
        ],
        profile: "local_2",
        heightMode: "follow",
        level: 0,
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
        profile: "local_2",
        heightMode: "follow",
        level: 0,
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
      const generatedOptions = {
        path: [
          [-32, -32],
          [-32, -30],
        ],
        profile: "local_2",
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
        generatedPreview: generatedPreview.result,
        restoredPreview: restoredPreview.result,
        savedChunkCount: saved.chunks.length,
        restoredChunkCount: restored.chunks.length,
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
  expect(result.roadKinds).toEqual([["roads"]]);
  expect(result.wetPreview.status).toBe("red");
  expect(result.wetPreview.reasons[0].code).toBe("terrain_not_supported_yet");
  expect(result.wetBuildError).toBe("WORKER_COMMAND_FAILED");
  expect(result.rejectedUnchanged).toBe(true);
  expect(result.outside.status).toBe("red");
  expect(result.outside.reasons[0].code).toBe("outside_world");
  expect(result.generatedPreview.status).toBe("green");
  expect(result.restoredPreview).toEqual(result.generatedPreview);
  expect(result.savedChunkCount).toBeGreaterThan(0);
  expect(result.restoredChunkCount).toBe(result.savedChunkCount);
});
