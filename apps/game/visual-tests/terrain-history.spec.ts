import { expect, test } from "@playwright/test";
import { openSourceHarness } from "./source-harness";

test("terrain undo restores only the latest operation across chunks @terrain", async ({
  page,
}) => {
  await openSourceHarness(page);
  const result = await page.evaluate(async () => {
    const moduleUrl = "/src/bridge/simulation-client.ts";
    const { SimulationClient } = await import(moduleUrl);
    const client = new SimulationClient();
    const chunk = (cx: number) =>
      new Promise<{ buffers: ArrayBuffer[] }>((resolve) => {
        const unsubscribe = client.onChunkData(
          (message: { cx: number; buffers: ArrayBuffer[] }) => {
            if (message.cx === cx) {
              unsubscribe();
              resolve(message);
            }
          },
        );
      });

    const delta = () =>
      new Promise<{ chunks: unknown }>((resolve) => {
        const unsubscribe = client.onWorldDelta(
          (message: { chunks: unknown }) => {
            unsubscribe();
            resolve(message);
          },
        );
      });
    const height = async (message: { buffers: ArrayBuffer[] }) => {
      const payload = new Blob([message.buffers[0].slice(10)])
        .stream()
        .pipeThrough(new DecompressionStream("deflate"));
      return new DataView(await new Response(payload).arrayBuffer()).getInt16(
        5,
        true,
      );
    };
    try {
      await client.waitUntilReady();
      await client.initializeWorld({
        bounds: { minX: -64, minZ: -64, maxX: 63, maxZ: 63 },
        source: { kind: "flat" },
      });
      const zero = chunk(0);
      const one = chunk(1);
      client.sendCommand({
        t: "chunks.want",
        list: [
          [0, 0, 0],
          [1, 0, 0],
        ],
      });
      await Promise.all([zero, one]);
      for (const [cx, tx] of [
        [0, 0],
        [1, 16],
      ]) {
        const changed = chunk(cx);
        const changeDelta = delta();
        client.sendCommand({
          t: "terrain.edit",
          op: "raise",
          area: { kind: "tile", tile: [tx, 0] },
          amount: 1,
          sharp: false,
        });
        await Promise.all([changed, changeDelta]);
      }
      const reverted = chunk(1);
      const undoDelta = delta();
      client.sendCommand({ t: "undo" });
      const revertedMessage = await reverted;
      const deltaMessage = await undoDelta;
      const unchanged = chunk(0);
      client.sendCommand({ t: "chunks.want", list: [[0, 0, 0]] });
      return {
        reverted: await height(revertedMessage),
        unchanged: await height(await unchanged),
        chunks: deltaMessage.chunks,
      };
    } finally {
      client.dispose();
    }
  });
  expect(result).toEqual({
    reverted: 0,
    unchanged: 1,
    chunks: [
      [0, -1, ["terrain"]],
      [0, 0, ["terrain"]],
      [1, -1, ["terrain"]],
      [1, 0, ["terrain"]],
    ],
  });
});

test("world bounds and modified chunks survive release in the real Worker @terrain", async ({
  page,
}) => {
  await openSourceHarness(page);
  const result = await page.evaluate(async () => {
    const moduleUrl = "/src/bridge/simulation-client.ts";
    const { SimulationClient } = await import(moduleUrl);
    const client = new SimulationClient();
    const receive = (cx: number, cz: number) =>
      new Promise<ArrayBuffer>((resolve) => {
        const unsubscribe = client.onChunkData(
          (message: { cx: number; cz: number; buffers: ArrayBuffer[] }) => {
            if (message.cx === cx && message.cz === cz) {
              unsubscribe();
              resolve(message.buffers[0]);
            }
          },
        );
      });
    const decodedHeight = async (buffer: ArrayBuffer) => {
      const payload = new Blob([buffer.slice(10)])
        .stream()
        .pipeThrough(new DecompressionStream("deflate"));
      return new DataView(await new Response(payload).arrayBuffer()).getInt16(
        5,
        true,
      );
    };
    try {
      await client.waitUntilReady();
      const results = [];
      for (const size of [128, 1024]) {
        const half = size / 2;
        await client.initializeWorld({
          bounds: { minX: -half, minZ: -half, maxX: half - 1, maxZ: half - 1 },
          source: { kind: "flat" },
        });
        const western = receive(-1, 0);
        const eastern = receive(0, 0);
        client.sendCommand({
          t: "chunks.want",
          list: [
            [-1, 0, 0],
            [0, 0, 0],
          ],
        });
        const [westernData] = await Promise.all([western, eastern]);
        const initialHeight = await decodedHeight(westernData);
        const edited = receive(-1, 0);
        client.sendCommand({
          t: "terrain.edit",
          op: "raise",
          area: { kind: "tile", tile: [-16, 0] },
          amount: 1,
          sharp: false,
        });
        await edited;
        client.sendCommand({
          t: "chunks.release",
          list: [
            [-1, 0],
            [0, 0],
          ],
        });
        const restored = receive(-1, 0);
        const regenerated = receive(0, 0);
        client.sendCommand({
          t: "chunks.want",
          list: [
            [-1, 0, 0],
            [0, 0, 0],
          ],
        });
        results.push([
          initialHeight,
          await decodedHeight(await restored),
          await decodedHeight(await regenerated),
        ]);
      }
      return results;
    } finally {
      client.dispose();
    }
  });
  expect(result).toEqual([
    [0, 1, 0],
    [0, 1, 0],
  ]);
});
