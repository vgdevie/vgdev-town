import { expect, test } from "@playwright/test";
import { GAME_CONSTANTS } from "../../../packages/shared/constants";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

test("touch tools edit the world and undo and redo water", async ({
  page,
  context,
}) => {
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
    } = {
      commands: [],
      deltas: 0,
      chunks: {},
      baselineChunks: {},
    };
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
  await page.goto("/?test=chunk_streaming&legacyTools=1");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 60000 },
  );
  const tools = page.getByRole("region", { name: "Terrain and water tools" });
  const state = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            toolTestState: {
              commands: {
                t: string;
                op?: string;
                sharp?: boolean;
                tiles?: number[][];
                add?: boolean;
                area?: { min: number[]; max: number[] };
              }[];
              deltas: number;
            };
          }
        ).toolTestState,
    );
  const delta = async (count: number) =>
    expect
      .poll(async () => (await state()).deltas)
      .toBeGreaterThanOrEqual(count);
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
        const [x, z] = tile;
        const cx = Math.floor(x / side);
        const cz = Math.floor(z / side);
        const compressed = (baseline ? state.baselineChunks : state.chunks)[
          `${cx},${cz}`
        ];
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

  await tools.locator("summary").click();
  await tools.getByLabel("Brush size").selectOption("2");
  await tools.getByLabel("Sharp edge").check();
  await tools.getByRole("button", { name: "Raise", exact: true }).click();
  const panel = tools.locator("details");
  const summary = panel.locator("summary");
  await expect(summary).toHaveAttribute(
    "aria-label",
    "Terrain and water tools: Raise",
  );
  await expect(summary).toHaveText("");
  await summary.click();
  await expect(panel).not.toHaveAttribute("open");
  await expect(tools.getByLabel("Brush size")).toBeHidden();
  const session = await context.newCDPSession(page);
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
    state.baselineChunks = { ...state.chunks };
  });
  const before = await canvas.screenshot();
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 195, y: 250 }],
  });
  expect(
    (await state()).commands.filter((command) => command.t === "terrain.edit"),
  ).toHaveLength(0);
  expect((await canvas.screenshot()).equals(before)).toBe(false);
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await delta(1);
  const terrain = (await state()).commands.find(
    (command) => command.t === "terrain.edit",
  );
  expect(terrain).toMatchObject({ op: "raise", sharp: true });
  if (!terrain?.area) throw new Error("Missing terrain area");
  expect((await tileState(terrain.area.min)).heights).toEqual(
    (await tileState(terrain.area.min, true)).heights.map(
      (height) => height + 1,
    ),
  );

  await summary.click();
  await expect(panel).toHaveAttribute("open", "");
  await expect(tools.getByLabel("Brush size")).toHaveValue("2");
  await expect(tools.getByLabel("Sharp edge")).toBeChecked();
  await expect(tools.getByRole("button", { name: "Raise" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await tools.getByRole("button", { name: "Add water", exact: true }).click();
  await expect
    .poll(async () => {
      await page.mouse.move(195, 350);
      return tools.locator(".terrain-tools__status").textContent();
    })
    .toBe("");
  await page.touchscreen.tap(195, 350);
  await delta(2);
  const water = (await state()).commands.find(
    (command) => command.t === "water.paint",
  );
  expect(water?.add).toBe(true);
  expect(water?.tiles).toHaveLength(4);
  if (!water?.tiles) throw new Error("Missing water tiles");
  for (const tile of water.tiles)
    expect((await tileState(tile)).wet).toBe(true);
  const raisedTile = await tileState(terrain.area.min);
  await tools.getByRole("button", { name: "Undo", exact: true }).click();
  await delta(3);
  for (const tile of water.tiles)
    expect((await tileState(tile)).wet).toBe(false);
  await tools.getByRole("button", { name: "Redo", exact: true }).click();
  await delta(4);
  for (const tile of water.tiles)
    expect((await tileState(tile)).wet).toBe(true);
  expect((await tileState(terrain.area.min)).heights).toEqual(
    raisedTile.heights,
  );
  await tools
    .getByRole("button", { name: "Remove water", exact: true })
    .click();
  await page.touchscreen.tap(195, 350);
  await delta(5);
  for (const tile of water.tiles)
    expect((await tileState(tile)).wet).toBe(false);
  expect(
    (await state()).commands
      .filter((command) => command.t === "water.paint")
      .at(-1)?.add,
  ).toBe(false);
  const count = (await state()).commands.filter(
    (command) => command.t === "water.paint",
  ).length;
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 195, y: 250 }],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchCancel",
    touchPoints: [],
  });
  expect(
    (await state()).commands.filter((command) => command.t === "water.paint"),
  ).toHaveLength(count);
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
  expect(
    (await state()).commands.filter((command) => command.t === "water.paint"),
  ).toHaveLength(count);
  expect(errors).toEqual([]);
});
