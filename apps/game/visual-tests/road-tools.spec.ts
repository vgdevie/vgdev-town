import { expect, test } from "@playwright/test";
import type {
  RoadProfileId,
  SimWorkerCommand,
  WorkerToMainMessage,
} from "@vgdev/shared";

interface RecoveryTestState {
  worker?: Worker;
  worldId?: number;
  chunks: Record<string, number[]>;
  chunkCounts: Record<string, number>;
  deltas: number;
  overlayUpdates: number;
  errors: string[];
  previews: string[];
  previewPieceIds: string[];
}

declare global {
  interface Window {
    recoveryTestState: RecoveryTestState;
    roadSendTestState: { attempts: number; forwarded: number };
    roadPreviewTestState: { attempts: number; forwarded: number };
  }
}

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  locale: "en-US",
});
test.setTimeout(120000);

test("rejected road edits leave the game and undo history intact", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state: RecoveryTestState = {
      chunks: {},
      chunkCounts: {},
      deltas: 0,
      overlayUpdates: 0,
      errors: [],
      previews: [],
      previewPieceIds: [],
    };
    window.recoveryTestState = state;
    window.Worker = new Proxy(window.Worker, {
      construct(target, args, newTarget) {
        const worker = Reflect.construct(target, args, newTarget) as Worker;
        const options = args[1] as WorkerOptions | undefined;
        if (options?.name === "sim-worker") {
          state.worker = worker;
          worker.addEventListener(
            "message",
            (event: MessageEvent<WorkerToMainMessage>) => {
              const message = event.data;
              if (message.t === "world.ready") state.worldId = message.worldId;
              if (message.t === "world.delta") state.deltas++;
              if (message.t === "preview") {
                state.previews.push(message.result.status);
                state.previewPieceIds = message.result.pieces.map(
                  (road) => road.id,
                );
              }
              if (message.t === "error")
                state.errors.push(`${message.code}: ${message.message}`);
              if (message.t === "chunk.data") {
                const buffer = message.buffers[0];
                if (!(buffer instanceof ArrayBuffer)) return;
                const key = `${message.cx},${message.cz}`;
                state.chunks[key] = [...new Uint8Array(buffer)];
                state.chunkCounts[key] = (state.chunkCounts[key] ?? 0) + 1;
              }
            },
          );
        }
        return worker;
      },
    });
  });
  await page.goto("/?map=128&preset=plain&seed=0&trees=0");
  await expect(page.locator(".mini-map")).toBeVisible();
  await expect(page.locator(".world-loading")).toBeHidden({ timeout: 60000 });
  await page.evaluate(() => {
    const fps = document.querySelectorAll(".debug-overlay__value")[1];
    if (!fps) throw new Error("FPS overlay is unavailable.");
    new MutationObserver(
      () => window.recoveryTestState.overlayUpdates++,
    ).observe(fps, { childList: true, characterData: true, subtree: true });
  });

  const send = async (command: SimWorkerCommand) => {
    await page.evaluate((next) => {
      const { worker, worldId } = window.recoveryTestState;
      if (!worker || worldId === undefined)
        throw new Error("Simulation world is unavailable.");
      worker.postMessage({ t: "world.command", worldId, command: next });
    }, command);
  };
  const chunks = [
    [-1, -1],
    [-1, 0],
    [0, -1],
    [0, 0],
  ] as const;
  const snapshot = async () => {
    const previous = await page.evaluate(
      (coordinates) =>
        coordinates.map(
          ([cx, cz]) =>
            window.recoveryTestState.chunkCounts[`${cx},${cz}`] ?? 0,
        ),
      chunks,
    );
    await send({
      t: "chunks.want",
      list: chunks.map(([cx, cz]) => [cx, cz, 0]),
    });
    await expect
      .poll(
        () =>
          page.evaluate(
            ({ coordinates, counts }) =>
              coordinates.every(
                ([cx, cz], index) =>
                  (window.recoveryTestState.chunkCounts[`${cx},${cz}`] ?? 0) >
                  counts[index],
              ),
            { coordinates: chunks, counts: previous },
          ),
        { timeout: 15000 },
      )
      .toBe(true);
    return page.evaluate(
      (coordinates) =>
        coordinates.map(([cx, cz]) => {
          const bytes = window.recoveryTestState.chunks[`${cx},${cz}`];
          if (!bytes) throw new Error(`Missing chunk ${cx},${cz}.`);
          return bytes;
        }),
      chunks,
    );
  };
  const apply = async (command: SimWorkerCommand) => {
    const before = await page.evaluate(() => ({
      deltas: window.recoveryTestState.deltas,
      errors: window.recoveryTestState.errors.length,
    }));
    await send(command);
    await expect
      .poll(
        () =>
          page.evaluate((previous) => {
            const state = window.recoveryTestState;
            if (state.errors.length > previous.errors)
              return state.errors.at(-1);
            return state.deltas > previous.deltas ? "delta" : "waiting";
          }, before),
        { timeout: 15000 },
      )
      .toBe("delta");
  };
  const highway = (path: readonly [number, number][]): SimWorkerCommand => ({
    t: "road.build",
    path,
    profile: "highway",
    heightMode: "follow",
    level: 0,
  });
  const previewRoad = async (
    path: readonly [number, number][],
    profile: RoadProfileId = "highway",
  ) => {
    const before = await page.evaluate(() => ({
      previews: window.recoveryTestState.previews.length,
      errors: window.recoveryTestState.errors.length,
    }));
    await send({
      t: "road.preview",
      path,
      profile,
      heightMode: "follow",
      level: 0,
    });
    await expect
      .poll(
        () =>
          page.evaluate((previous) => {
            const state = window.recoveryTestState;
            return (
              state.previews[previous.previews] ??
              state.errors[previous.errors] ??
              "waiting"
            );
          }, before),
        { timeout: 30000 },
      )
      .toMatch(/green|yellow/);
  };

  const empty = await snapshot();
  await previewRoad([
    [2, 1],
    [2, 7],
  ]);
  await apply(
    highway([
      [2, 1],
      [2, 7],
    ]),
  );
  const firstRoad = await snapshot();
  expect(firstRoad).not.toEqual(empty);

  await send(
    highway([
      [0, 4],
      [5, 4],
    ]),
  );
  const notice = page.locator(".game-error");
  await expect(notice.getByRole("alert")).toContainText(
    "highway_crossing_not_allowed",
    { timeout: 15000 },
  );
  await expect(page.locator(".mini-map")).toBeVisible();
  await expect(page.locator(".debug-overlay")).not.toContainText(
    "Renderer initialization failed",
  );
  const updatesAtError = await page.evaluate(
    () => window.recoveryTestState.overlayUpdates,
  );
  await expect
    .poll(() => page.evaluate(() => window.recoveryTestState.overlayUpdates), {
      timeout: 10000,
    })
    .toBeGreaterThan(updatesAtError);
  expect(await snapshot()).toEqual(firstRoad);
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toBeHidden();

  await previewRoad([
    [3, 1],
    [3, 7],
  ]);
  await apply(
    highway([
      [3, 1],
      [3, 7],
    ]),
  );
  expect(await snapshot()).not.toEqual(firstRoad);
  await apply({ t: "undo" });
  expect(await snapshot()).toEqual(firstRoad);
  await apply({ t: "undo" });
  expect(await snapshot()).toEqual(empty);

  const diagonal: [number, number][] = [
    [-35, 5],
    [-34, 6],
    [-33, 7],
    [-32, 8],
  ];
  await previewRoad(diagonal, "street");
  expect(
    await page.evaluate(() =>
      window.recoveryTestState.previewPieceIds.some((id) =>
        id.endsWith("/diag"),
      ),
    ),
  ).toBe(true);
  await apply({
    t: "road.build",
    path: diagonal,
    profile: "street",
    heightMode: "follow",
    level: 0,
  });
  await expect(notice).toBeHidden();

  await page.evaluate(() => {
    const { worker } = window.recoveryTestState;
    if (!worker) throw new Error("Simulation worker is unavailable.");
    worker.dispatchEvent(
      new ErrorEvent("error", { message: "simulated crash" }),
    );
  });
  await expect(page.locator(".debug-overlay")).toContainText(
    "session world state was lost",
  );
});

test("a synchronous send failure does not claim that a road was sent", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = { attempts: 0, forwarded: 0 };
    window.roadSendTestState = state;
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(target, worker: Worker, args: [unknown, ...unknown[]]) {
        const message = args[0] as {
          t?: string;
          command?: { t?: string };
        };
        if (
          message.t === "world.command" &&
          message.command?.t === "road.build"
        ) {
          state.attempts++;
          if (state.attempts === 1)
            throw new Error("Cannot send road command.");
          state.forwarded++;
        }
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
  const tools = page.getByRole("region", { name: "Roads" });
  await tools.locator("summary").click();
  await tools.getByLabel("Highway", { exact: true }).click();
  await page.touchscreen.tap(195, 600);
  await page.touchscreen.tap(195, 550);
  await expect(tools.getByRole("status")).toContainText(
    "Cannot send road command.",
  );
  await expect(tools.getByRole("status")).toHaveAttribute("data-state", "red");
  await expect(page.locator(".game-error").getByRole("alert")).toContainText(
    "Cannot send road command.",
  );
  await page
    .locator(".game-error")
    .getByRole("button", { name: "Dismiss" })
    .click();
  await page.touchscreen.tap(195, 600);
  await expect(tools.getByRole("status")).toContainText("Choose a direction");
  await page.touchscreen.tap(195, 550);
  await expect
    .poll(() => page.evaluate(() => window.roadSendTestState.forwarded))
    .toBe(1);
});

test("a failed preview can be retried for the same path", async ({ page }) => {
  await page.addInitScript(() => {
    const state = { attempts: 0, forwarded: 0 };
    window.roadPreviewTestState = state;
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(target, worker: Worker, args: [unknown, ...unknown[]]) {
        const message = args[0] as {
          t?: string;
          command?: { t?: string };
        };
        if (
          message.t === "world.command" &&
          message.command?.t === "road.preview"
        ) {
          state.attempts++;
          if (state.attempts === 1)
            throw new Error("Cannot send road preview.");
          state.forwarded++;
        }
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
  const tools = page.getByRole("region", { name: "Roads" });
  await tools.locator("summary").click();
  await tools.getByLabel("Highway", { exact: true }).click();
  await page.touchscreen.tap(195, 600);
  await page.mouse.move(195, 550);
  await expect(tools.getByRole("status")).toContainText(
    "Cannot send road preview.",
  );
  await page
    .locator(".game-error")
    .getByRole("button", { name: "Dismiss" })
    .click();
  await page.mouse.move(196, 550);
  await expect
    .poll(() => page.evaluate(() => window.roadPreviewTestState.forwarded))
    .toBe(1);
});

test("road tools expose the palette and build with two taps", async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    const state: {
      commands: {
        t: string;
        id?: string;
        origin?: unknown;
        rotation?: number;
        profile?: string;
        path?: unknown[];
      }[];
    } = {
      commands: [],
    };
    Object.assign(window, { roadToolTestState: state });
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(target, worker: Worker, args: [unknown, ...unknown[]]) {
        const message = args[0] as {
          t?: string;
          command?: { t: string; profile?: string; path?: unknown[] };
        };
        if (message.t === "world.command" && message.command)
          state.commands.push(message.command);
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
  const tools = page.getByRole("region", { name: "Roads" });
  await tools.locator("summary").click();
  await expect(tools.locator(".road-tools__profile")).toHaveCount(8);
  await tools.getByLabel("Highway", { exact: true }).click();
  await expect(tools.getByLabel("Highway", { exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(tools.getByLabel("Height")).toHaveValue("follow");
  await expect(tools.getByLabel("Under bridge")).not.toBeChecked();
  await tools.getByLabel("Height").selectOption("fixed");
  const levelSelect = tools.locator(".road-tools__options select").nth(1);
  await expect(levelSelect).toBeVisible();
  await expect(levelSelect.locator("option")).toHaveCount(2);
  await tools.getByLabel("Height").selectOption("follow");

  const canvas = page.locator("canvas");
  await page.touchscreen.tap(195, 600);
  await expect(tools.getByRole("status")).toContainText("Choose a direction");
  await expect(page.locator(".road-ruler__mark").first()).toBeVisible();
  await page.touchscreen.tap(195, 550);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as {
            roadToolTestState: {
              commands: { t: string; profile?: string; path?: unknown[] }[];
            };
          }
        ).roadToolTestState.commands.some(
          (command) =>
            command.t === "road.build" &&
            command.profile === "highway" &&
            (command.path?.length ?? 0) > 1,
        ),
      ),
    )
    .toBe(true);
  await expect(tools.getByRole("status")).toHaveAttribute(
    "data-state",
    /green|yellow|red/,
    { timeout: 15000 },
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as {
            roadToolTestState: {
              commands: {
                t: string;
                profile?: string;
                path?: unknown[];
              }[];
            };
          }
        ).roadToolTestState.commands.some(
          (command) =>
            command.t === "road.preview" &&
            command.profile === "highway" &&
            (command.path?.length ?? 0) > 1,
        ),
      ),
    )
    .toBe(true);
  await tools.getByRole("button", { name: "Undo", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as {
            roadToolTestState: { commands: { t: string }[] };
          }
        ).roadToolTestState.commands.some((command) => command.t === "undo"),
      ),
    )
    .toBe(true);

  await tools.getByLabel("Template").selectOption("diamond");
  await tools.getByLabel("Rotation").selectOption("90");
  await tools.getByRole("button", { name: "Place template" }).click();
  await expect(tools.getByRole("status")).toContainText(
    "Choose the template anchor",
  );
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Game canvas is unavailable.");
  await page.touchscreen.tap(195, 600);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as {
            roadToolTestState: {
              commands: {
                t: string;
                id?: string;
                rotation?: number;
              }[];
            };
          }
        ).roadToolTestState.commands.some(
          (command) =>
            command.t === "template.place" &&
            command.id === "diamond" &&
            command.rotation === 90,
        ),
      ),
    )
    .toBe(true);

  const session = await context.newCDPSession(page);
  const buildCount = await page.evaluate(
    () =>
      (
        window as unknown as {
          roadToolTestState: { commands: { t: string }[] };
        }
      ).roadToolTestState.commands.filter(
        (command) => command.t === "road.build",
      ).length,
  );
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { x: box.x + box.width / 3, y: box.y + box.height / 2 },
      { x: box.x + (box.width * 2) / 3, y: box.y + box.height / 2 },
    ],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  expect(
    await page.evaluate(
      () =>
        (
          window as unknown as {
            roadToolTestState: { commands: { t: string }[] };
          }
        ).roadToolTestState.commands.filter(
          (command) => command.t === "road.build",
        ).length,
    ),
  ).toBe(buildCount);
});
