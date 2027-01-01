import { expect, test } from "@playwright/test";
import { GAME_CONSTANTS } from "../../../packages/shared/constants";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

test("terrain tools edit terrain and water from the build-tools panel @terrain", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.addInitScript(() => {
    const state: {
      commands: unknown[];
      deltas: number;
      chunks: Record<string, ArrayBuffer>;
      baselineChunks: Record<string, ArrayBuffer>;
    } = { commands: [], deltas: 0, chunks: {}, baselineChunks: {} };
    Object.assign(window, { toolTestState: state });
    const seen = new WeakSet<Worker>();
    Worker.prototype.addEventListener = new Proxy(
      Worker.prototype.addEventListener,
      {
        apply(target, worker: Worker, args: unknown[]) {
          if (args[0] === "message" && !seen.has(worker)) {
            seen.add(worker);
            Reflect.apply(target, worker, [
              "message",
              (
                event: MessageEvent<{
                  t: string;
                  cx: number;
                  cz: number;
                  buffers: ArrayBuffer[];
                }>,
              ) => {
                if (event.data.t === "world.delta") state.deltas++;
                if (event.data.t === "chunk.data")
                  state.chunks[`${event.data.cx},${event.data.cz}`] =
                    event.data.buffers[0].slice(0);
              },
            ]);
          }
          return Reflect.apply(target, worker, args);
        },
      },
    );
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(target, worker: Worker, args: [unknown, ...unknown[]]) {
        const message = args[0] as { t?: string; command?: unknown };
        if (message.t === "world.command") state.commands.push(message.command);
        return Reflect.apply(target, worker, args);
      },
    });
  });
  await page.goto("/?test=chunk_streaming");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 60000 },
  );
  const state = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            toolTestState: {
              commands: {
                t: string;
                op?: string;
                area?: { min: number[]; max: number[] };
                tiles?: number[][];
                add?: boolean;
              }[];
              deltas: number;
              chunks: Record<string, ArrayBuffer>;
            };
          }
        ).toolTestState,
    );
  const delta = async (count: number) =>
    expect
      .poll(async () => (await state()).deltas)
      .toBeGreaterThanOrEqual(count);
  const selectTool = async (tool: string) => {
    const panel = page.locator(".build-tools__panel");
    const currentTool = page.locator(".build-tools__current");
    if (await currentTool.isVisible()) {
      await currentTool.click();
    } else {
      await page.getByRole("button", { name: "Tools", exact: true }).click();
      await panel.getByRole("button", { name: "Nature", exact: true }).click();
    }
    if (tool === "Water") await panel.locator(".build-tools__back").click();
    else if (
      await panel
        .getByRole("button", { name: "Terrain", exact: true })
        .isVisible()
    )
      await panel.getByRole("button", { name: "Terrain", exact: true }).click();
    await panel.getByRole("button", { name: tool, exact: true }).click();
  };
  const setBrushSize = async (size: number) => {
    const row = page.locator('.tool-submenu__row[data-row="brush"]');
    const value = async () =>
      Number(await row.locator(".tool-submenu__value").textContent());
    while ((await value()) > size)
      await row.getByRole("button", { name: "Decrease brush size" }).click();
    while ((await value()) < size)
      await row.getByRole("button", { name: "Increase brush size" }).click();
    await expect(row.locator(".tool-submenu__value")).toHaveText(String(size));
  };
  const tileState = async (tile: number[], baseline = false) =>
    page.evaluate(
      async ({ tile, baseline, side, waterSection, heightsSection }) => {
        const state = (
          window as unknown as {
            toolTestState: {
              chunks: Record<string, ArrayBuffer>;
              baselineChunks: Record<string, ArrayBuffer>;
            };
          }
        ).toolTestState;
        const chunks = baseline ? state.baselineChunks : state.chunks;
        const [x, z] = tile;
        const cx = Math.floor(x / side);
        const cz = Math.floor(z / side);
        const compressed = chunks[`${cx},${cz}`];
        if (!compressed) throw new Error("Missing chunk data");
        const stream = new Blob([compressed.slice(10)])
          .stream()
          .pipeThrough(new DecompressionStream("deflate"));
        const payload = new DataView(await new Response(stream).arrayBuffer());
        const index = (z - cz * side) * side + x - cx * side;
        let heights: number[] = [];
        let wet = false;
        for (let offset = 0; offset < payload.byteLength;) {
          const id = payload.getUint8(offset);
          const length = payload.getUint32(offset + 1, true);
          offset += 5;
          if (id === heightsSection)
            heights = Array.from({ length: 4 }, (_, corner) =>
              payload.getInt16(offset + (index * 4 + corner) * 2, true),
            );
          if (id === waterSection)
            wet = !!(
              payload.getUint8(offset + Math.floor(index / 8)) &
              (1 << (index % 8))
            );
          offset += length;
        }
        return { heights, wet };
      },
      {
        tile,
        baseline,
        side: GAME_CONSTANTS.grid.tilesPerChunkEdge,
        waterSection: GAME_CONSTANTS.worldFormat.sectionWater,
        heightsSection: GAME_CONSTANTS.worldFormat.sectionHeights,
      },
    );
  const session = await page.context().newCDPSession(page);
  const canvas = page.locator("canvas");
  await page.evaluate(() => {
    const state = (
      window as unknown as {
        toolTestState: {
          chunks: Record<string, ArrayBuffer>;
          baselineChunks: Record<string, ArrayBuffer>;
        };
      }
    ).toolTestState;
    state.baselineChunks = Object.fromEntries(
      Object.entries(state.chunks).map(([key, buffer]) => [
        key,
        buffer.slice(0),
      ]),
    );
  });
  const tap = async (x: number, y: number) => {
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    await session.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  };

  await selectTool("Raise");
  await setBrushSize(1);
  await tap(195, 250);
  await delta(1);
  const raise = (await state()).commands.findLast(
    (command) => command.t === "terrain.edit",
  );
  expect(raise).toMatchObject({ op: "raise" });
  if (!raise?.area) throw new Error("Missing raise area");
  expect(raise.area.max[0] - raise.area.min[0] + 1).toBe(1);
  expect(raise.area.max[1] - raise.area.min[1] + 1).toBe(1);
  const initialRaisedTile = await tileState(raise.area.min, true);
  const raisedTile = await tileState(raise.area.min);
  expect(raisedTile.heights).not.toEqual(initialRaisedTile.heights);

  await selectTool("Smooth");
  await setBrushSize(1);
  await tap(195, 250);
  await delta(2);
  expect(
    (await state()).commands.filter(
      (command) => command.t === "terrain.edit" && command.op === "smooth",
    ),
  ).toHaveLength(1);
  const smoothedTile = await tileState(raise.area.min);
  expect(smoothedTile.heights).not.toEqual(raisedTile.heights);

  await selectTool("Lower");
  await setBrushSize(9);
  const beforeLowerTile = await tileState(raise.area.min);
  await tap(195, 250);
  await delta(3);
  const lower = (await state()).commands.findLast(
    (command) => command.t === "terrain.edit",
  );
  expect(lower).toMatchObject({ op: "lower" });
  if (!lower?.area) throw new Error("Missing lower area");
  expect(lower.area.max[0] - lower.area.min[0] + 1).toBe(9);
  expect(lower.area.max[1] - lower.area.min[1] + 1).toBe(9);
  expect((await tileState(raise.area.min)).heights).not.toEqual(
    beforeLowerTile.heights,
  );

  await selectTool("Water");
  await setBrushSize(1);
  await tap(195, 350);
  await delta(4);
  const water = (await state()).commands.findLast(
    (command) => command.t === "water.paint",
  );
  expect(water?.add).toBe(true);
  expect(water?.tiles).toHaveLength(1);
  if (!water?.tiles) throw new Error("Missing water tile");
  const waterTile = water.tiles[0];
  expect((await tileState(waterTile)).wet).toBe(true);

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await delta(5);
  expect((await tileState(waterTile)).wet).toBe(false);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await delta(6);
  expect((await tileState(waterTile)).wet).toBe(true);

  await tap(195, 350);
  await delta(7);
  const waterCommands = (await state()).commands.filter(
    (command) => command.t === "water.paint",
  );
  expect(waterCommands.at(-1)?.add).toBe(false);
  expect((await tileState(waterTile)).wet).toBe(false);

  const previousDeltas = (await state()).deltas;
  const beforeDrag = await canvas.screenshot();
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 195, y: 250 }],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: 275, y: 300 }],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await expect
    .poll(async () => (await canvas.screenshot()).equals(beforeDrag))
    .toBe(false);
  expect((await state()).deltas).toBe(previousDeltas);
  expect(errors).toEqual([]);
});
