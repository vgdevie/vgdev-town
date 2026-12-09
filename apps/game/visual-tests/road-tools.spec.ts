import { expect, test, type Page } from "@playwright/test";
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
    roadRulersTestState: { attempts: number; forwarded: number };
    roadToolTestState: {
      commands: SimWorkerCommand[];
      rulerResponses: number[];
    };
  }
}

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  locale: "en-US",
});
test.setTimeout(120000);

async function activateRoadProfile(page: Page, profile: string) {
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Tools" });
  const roads = panel.getByRole("button", { name: "Roads", exact: true });
  if (await roads.count()) await roads.click();
  await panel.getByRole("button", { name: profile, exact: true }).click();
}

test("rejected road edits leave the game and undo history intact @roads", async ({
  page,
}) => {
  test.setTimeout(120_000);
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
  await expect(page.locator("#app")).toHaveAttribute(
    "data-world-status",
    "ready",
    { timeout: 60_000 },
  );
  await expect(page.locator(".mini-map")).toBeVisible();
  await page.evaluate(() => {
    const fps = document.querySelector(".debug-overlay__value");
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

  await apply(
    highway([
      [4, 1],
      [4, 7],
    ]),
  );
  expect(await snapshot()).not.toEqual(firstRoad);
  await apply({ t: "undo" });
  expect(await snapshot()).toEqual(firstRoad);
  await send(
    highway([
      [-100, 4],
      [5, 4],
    ]),
  );
  const notice = page.locator(".game-error");
  await expect(notice.getByRole("alert")).toContainText("Outside the map", {
    timeout: 15000,
  });
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toBeHidden();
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
  await expect(page.locator(".game-error")).toContainText(
    "session world state was lost",
  );
});

test("a synchronous road build failure can be retried @roads", async ({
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
  await activateRoadProfile(page, "Street");
  const submenu = page.locator(".tool-submenu");
  await page.touchscreen.tap(195, 600);
  await expect(submenu.locator('[data-row="road-end-level"]')).toBeVisible();
  await page.touchscreen.tap(195, 550);
  await expect(page.locator(".game-error").getByRole("alert")).toContainText(
    "Cannot send road command.",
  );
  await page
    .locator(".game-error")
    .getByRole("button", { name: "Dismiss" })
    .click();
  await page.touchscreen.tap(195, 550);
  await expect
    .poll(() => page.evaluate(() => window.roadSendTestState.forwarded))
    .toBe(1);
});

test("a failed ruler request can be retried at the same start @roads", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = { attempts: 0, forwarded: 0 };
    window.roadRulersTestState = state;
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(target, worker: Worker, args: [unknown, ...unknown[]]) {
        const message = args[0] as {
          t?: string;
          command?: { t?: string };
        };
        if (
          message.t === "world.command" &&
          message.command?.t === "road.rulers"
        ) {
          state.attempts++;
          if (state.attempts === 1) throw new Error("Cannot send road rulers.");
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
  await activateRoadProfile(page, "Street");
  await page.touchscreen.tap(195, 600);
  await expect(page.locator(".game-error").getByRole("alert")).toContainText(
    "Cannot send road rulers.",
  );
  await page
    .locator(".game-error")
    .getByRole("button", { name: "Dismiss" })
    .click();
  await page.touchscreen.tap(195, 600);
  await expect
    .poll(() => page.evaluate(() => window.roadRulersTestState.forwarded))
    .toBe(1);
});

test("road tools switch phases and build levelled roads @roads", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const state: {
      commands: SimWorkerCommand[];
      rulerResponses: number[];
    } = { commands: [], rulerResponses: [] };
    window.roadToolTestState = state;
    Worker.prototype.addEventListener = new Proxy(
      Worker.prototype.addEventListener,
      {
        apply(target, worker: Worker, args: unknown[]) {
          const [type, listener, ...options] = args;
          if (type === "message" && typeof listener === "function") {
            const wrapped = function (this: Worker, event: MessageEvent) {
              const message = event.data as { t?: string; requestId?: number };
              if (
                message.t === "road.rulers.result" &&
                typeof message.requestId === "number"
              ) {
                state.rulerResponses.push(message.requestId);
              }
              return listener.call(this, event);
            };
            return Reflect.apply(target, worker, [type, wrapped, ...options]);
          }
          return Reflect.apply(target, worker, args);
        },
      },
    );
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(target, worker: Worker, args: [unknown, ...unknown[]]) {
        const message = args[0] as {
          t?: string;
          command?: SimWorkerCommand;
        };
        if (message.t === "world.command" && message.command)
          state.commands.push(message.command);
        return Reflect.apply(target, worker, args);
      },
    });
  });
  await page.goto("/?test=chunk_streaming&preset=river-valley&seed=0");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 60000 },
  );
  await activateRoadProfile(page, "Street");
  const submenu = page.locator(".tool-submenu");
  await expect(submenu.locator('[data-row="road-join"]')).toBeVisible();
  await expect(
    submenu.locator('[data-row="road-constant-height"]'),
  ).toBeVisible();
  await expect(submenu.locator('[data-row="road-start-level"]')).toBeVisible();
  const canvas = page.locator("canvas");
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Game canvas is unavailable.");
  const tapScreen = (x: number, y: number) =>
    page.mouse.click(box.x + x, box.y + y);
  await submenu.locator('[data-action="road-constant-height-toggle"]').click();
  await expect(
    submenu.locator('[data-action="road-constant-height-toggle"]'),
  ).toHaveAttribute("aria-pressed", "true");
  await tapScreen(20, 422);
  await expect(submenu.locator('[data-row="road-end-level"]')).toBeVisible();
  await expect(
    submenu.locator('[data-action="road-end-level-increase"]'),
  ).toHaveAttribute("aria-disabled", "true");
  const buildCount = await page.evaluate(
    () =>
      (
        window as unknown as {
          roadToolTestState: { commands: SimWorkerCommand[] };
        }
      ).roadToolTestState.commands.filter(
        (command) => command.t === "road.build",
      ).length,
  );
  await submenu
    .locator('[data-action="road-end-level-increase"]')
    .dispatchEvent("click");
  await expect(page.locator(".game-error").getByRole("alert")).toContainText(
    "End level is fixed by constant height.",
  );
  expect(
    await page.evaluate(
      () =>
        (
          window as unknown as {
            roadToolTestState: { commands: SimWorkerCommand[] };
          }
        ).roadToolTestState.commands.filter(
          (command) => command.t === "road.build",
        ).length,
    ),
  ).toBe(buildCount);
  await page
    .locator(".game-error")
    .getByRole("button", { name: "Dismiss" })
    .click();
  await submenu.locator('[data-action="road-constant-height-toggle"]').click();
  await expect(
    submenu.locator('[data-action="road-constant-height-toggle"]'),
  ).toHaveAttribute("aria-pressed", "false");

  await expect(submenu.locator('[data-row="road-end-level"]')).toBeVisible();
  const joinToggle = submenu.locator('[data-action="road-join-toggle"]');
  await expect(submenu.locator('[data-row="road-join"]')).toBeVisible();
  await expect(joinToggle).toHaveAttribute("aria-pressed", "true");
  await joinToggle.click();
  await expect(joinToggle).toHaveAttribute("aria-pressed", "false");
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const command = window.roadToolTestState.commands
            .filter((entry) => entry.t === "road.rulers")
            .at(-1);
          return (
            command?.join === false &&
            window.roadToolTestState.rulerResponses.includes(command.requestId)
          );
        }),
      { timeout: 15_000 },
    )
    .toBe(true);
  await expect(submenu.locator('[data-row="road-start-level"]')).toHaveCount(0);
  await expect(
    submenu.locator('[data-row="road-end-level"] .tool-submenu__value'),
  ).toHaveText("0");
  await submenu.locator('[data-action="road-end-level-increase"]').click();
  await submenu.locator('[data-action="road-end-level-increase"]').click();
  await expect(
    submenu.locator('[data-row="road-end-level"] .tool-submenu__value'),
  ).toHaveText("2");
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const command = window.roadToolTestState.commands
            .filter((command) => command.t === "road.rulers")
            .at(-1);
          return (
            command?.endLevel === 2 &&
            window.roadToolTestState.rulerResponses.includes(command.requestId)
          );
        }),
      { timeout: 15_000 },
    )
    .toBe(true);
  const uphillEnd = page
    .locator(".road-ruler__distance:visible")
    .filter({ hasText: /^10$/ })
    .first();
  await expect(uphillEnd).toBeVisible();
  const uphillBox = await uphillEnd.boundingBox();
  if (!uphillBox) throw new Error("Uphill ruler endpoint is unavailable.");
  await page.mouse.click(
    uphillBox.x + uphillBox.width / 2,
    uphillBox.y + uphillBox.height / 2,
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as {
            roadToolTestState: { commands: SimWorkerCommand[] };
          }
        ).roadToolTestState.commands.some(
          (command) =>
            command.t === "road.build" &&
            command.profile === "street" &&
            command.startLevel === 0 &&
            command.endLevel === 2 &&
            command.join === false,
        ),
      ),
    )
    .toBe(true);
  await expect(
    submenu.locator('[data-row="road-start-level"] .tool-submenu__value'),
  ).toHaveText("2");
  await expect(submenu.locator('[data-row="road-end-level"]')).toHaveCount(0);
  await expect(page.locator(".road-ruler__distance")).toHaveCount(0);
  await expect(joinToggle).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "Cancel tool", exact: true }).click();
  await activateRoadProfile(page, "Street");
  await expect(
    submenu.locator('[data-row="road-start-level"] .tool-submenu__value'),
  ).toHaveText("0");
  await submenu.locator('[data-action="road-start-level-increase"]').click();
  await tapScreen(20, 422);
  await expect(submenu.locator('[data-row="road-end-level"]')).toBeVisible();
  const distance = page
    .locator(
      ".road-ruler__distance:not(.road-ruler__distance--blocked):visible",
    )
    .filter({ hasText: /^10$/ })
    .first();
  await expect(distance).toBeVisible();
  const targetTile = await distance.getAttribute("data-tile");
  const distanceBox = await distance.boundingBox();
  if (!targetTile || !distanceBox)
    throw new Error("Distance marker is unavailable.");
  await page.mouse.click(
    distanceBox.x + distanceBox.width / 2,
    distanceBox.y + distanceBox.height / 2,
  );
  await expect(submenu.locator('[data-row="road-start-level"]')).toBeVisible();
  const lastBuild = await page.evaluate(() =>
    window.roadToolTestState.commands
      .filter((command) => command.t === "road.build")
      .at(-1),
  );
  expect(lastBuild?.startLevel).toBe(1);
  expect(lastBuild?.path.at(-1)?.join(",")).toBe(targetTile);
  expect(lastBuild?.path).toHaveLength(11);
  await expect(canvas).toBeVisible();
});
