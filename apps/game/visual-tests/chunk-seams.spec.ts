import { expect, test } from "@playwright/test";
import { waitForNextRenderedFrame } from "./render-helpers";
import { openSourceHarness } from "./source-harness";

test.setTimeout(120_000);

test("chunk_seams visual regression @chunks", async ({ page }) => {
  await page.goto("/?test=chunk_seams");
  await expect(page.locator("#app")).toHaveAttribute("data-test-ready", "true", {
    timeout: 60_000,
  });
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "chunk-seams.png",
    {
      animations: "disabled",
      threshold: 0,
      maxDiffPixels: 0,
      timeout: 30_000,
    },
  );
});

test("rounded terrain surfaces visual regression @chunks", async ({ page }) => {
  await page.goto("/?test=surface_smoothing");
  await expect(page.locator("#app")).toHaveAttribute("data-test-ready", "true", {
    timeout: 60_000,
  });
  await page.mouse.move(400, 300);
  await page.mouse.wheel(0, 250);
  await waitForNextRenderedFrame(page);
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "surface-smoothing.png",
    { animations: "disabled", threshold: 0, maxDiffPixels: 0, timeout: 30_000 },
  );
});

test("edited terrain meshes stay seamless across chunk corners @chunks", async ({
  page,
}) => {
  await openSourceHarness(page);
  const result = await page.evaluate(async () => {
    const moduleUrl = "/src/bridge/simulation-client.ts";
    const { SimulationClient } = await import(moduleUrl);
    const client = new SimulationClient();
    const meshWorker = new Worker("/src/streaming/mesh-worker.ts?worker_file&type=module", {
      type: "module",
    });
    meshWorker.postMessage({
      t: "configure",
      bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
    });
    const chunks = [
      [-1, -1],
      [0, -1],
      [-1, 0],
      [0, 0],
    ];
    const latest = new Map<string, ArrayBuffer[]>();
    try {
      await client.waitUntilReady();
      await client.initializeWorld({
        bounds: { minX: -64, minZ: -64, maxX: 63, maxZ: 63 },
        source: { kind: "flat" },
      });
      client.onChunkData(
        (message: { cx: number; cz: number; buffers: ArrayBuffer[] }) => {
          latest.set(`${message.cx},${message.cz}`, message.buffers);
        },
      );
      const loaded = new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          if (latest.size === chunks.length) {
            clearInterval(timer);
            resolve();
          }
        }, 10);
      });
      client.sendCommand({
        t: "chunks.want",
        list: chunks.map(([cx, cz]) => [cx, cz, 0]),
      });
      await loaded;
      const edits = [
        { op: "raise", area: { kind: "tile", tile: [-1, -1] }, amount: 3 },
        {
          op: "raise",
          area: { kind: "area", min: [0, 0], max: [2, 1] },
          amount: 2,
        },
        {
          op: "flatten",
          area: { kind: "area", min: [0, -3], max: [1, -1] },
          amount: 0,
        },
        {
          op: "smooth",
          area: { kind: "area", min: [-2, 1], max: [1, 2] },
          amount: 0,
        },
        { op: "lower", area: { kind: "tile", tile: [-1, 5] }, amount: 2 },
      ];
      for (const edit of edits) {
        const delta = new Promise<void>((resolve) => {
          const unsubscribe = client.onWorldDelta(() => {
            unsubscribe();
            resolve();
          });
        });
        client.sendCommand({ t: "terrain.edit", sharp: false, ...edit });
        await delta;
      }

      const meshes = new Map<number, Float32Array>();
      const built = new Promise<void>((resolve, reject) => {
        meshWorker.onmessage = (
          event: MessageEvent<
            | {
                t: "mesh";
                requestId: number;
                geometry: { positions: Float32Array };
              }
            | { t: "error"; message: string }
          >,
        ) => {
          if (event.data.t === "error") {
            reject(new Error(event.data.message));
            return;
          }
          meshes.set(event.data.requestId, event.data.geometry.positions);
          if (meshes.size === chunks.length) resolve();
        };
      });
      for (const [cx, cz] of chunks) {
        meshWorker.postMessage({
          t: "store",
          cx,
          cz,
          buffer: latest.get(`${cx},${cz}`)?.[0],
          buildingMask: latest.get(`${cx},${cz}`)?.[1],
        });
      }
      chunks.forEach(([cx, cz], requestId) =>
        meshWorker.postMessage({ t: "build", cx, cz, requestId }),
      );
      await built;

      const size = 160;
      const heights = new Map<string, Set<number>>();
      chunks.forEach(([cx, cz], requestId) => {
        const positions = meshes.get(requestId) ?? new Float32Array();
        for (let index = 0; index < positions.length; index += 3) {
          const key = `${positions[index] + cx * size},${positions[index + 2] + cz * size}`;
          const values = heights.get(key) ?? new Set<number>();
          values.add(positions[index + 1]);
          heights.set(key, values);
        }
      });
      const conflicts = [...heights].filter(([, values]) => values.size > 1);
      const values = [...heights.values()].flatMap((set) => [...set]);
      return {
        conflicts: conflicts.map(([key]) => key),
        raised: Math.max(...values) > 0,
        lowered: Math.min(...values) < 0,
      };
    } finally {
      meshWorker.terminate();
      client.dispose();
    }
  });
  expect(result).toEqual({ conflicts: [], raised: true, lowered: true });
});
