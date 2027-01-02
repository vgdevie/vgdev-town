import { expect, test } from "@playwright/test";
import { GAME_CONSTANTS } from "../../../packages/shared/constants.ts";
import type {
  SimWorkerCommand,
  TripMarker,
  WorkerToMainMessage,
} from "@vgdev/shared";

interface BuildToolTestState {
  changes: (string | null)[];
  commands: SimWorkerCommand[];
  canvasPointers: string[];
}

declare global {
  interface Window {
    buildToolTestState: BuildToolTestState;
    historyTestState: {
      chunks: Record<string, number[]>;
      deltaCount: number;
      worldId: number;
      previews: Extract<WorkerToMainMessage, { t: "preview" }>[];
      errors: Extract<WorkerToMainMessage, { t: "error" }>[];
      tripMarkers: readonly TripMarker[];
    };
    historyTestWorker: Worker;
  }
}

function observeHistoryWorker(): void {
  window.historyTestState = {
    chunks: {},
    deltaCount: 0,
    worldId: 0,
    previews: [],
    errors: [],
    tripMarkers: [],
  };
  const observed = new WeakSet<Worker>();
  Worker.prototype.addEventListener = new Proxy(
    Worker.prototype.addEventListener,
    {
      apply(target, worker: Worker, args: [string, ...unknown[]]) {
        if (args[0] === "message" && !observed.has(worker)) {
          observed.add(worker);
          Reflect.apply(target, worker, [
            "message",
            (event: MessageEvent<WorkerToMainMessage>) => {
              if (worker !== window.historyTestWorker) return;
              const response = event.data;
              if (response.t === "chunk.data") {
                window.historyTestState.chunks[
                  `${response.cx},${response.cz}`
                ] = Array.from(new Uint8Array(response.buffers[0]));
              } else if (response.t === "world.delta") {
                window.historyTestState.deltaCount++;
              } else if (response.t === "preview") {
                window.historyTestState.previews.push(response);
              } else if (response.t === "debug.markers.data") {
                window.historyTestState.tripMarkers = response.tripMarkers;
              } else if (response.t === "error") {
                window.historyTestState.errors.push(response);
              }
            },
          ]);
        }
        return Reflect.apply(target, worker, args);
      },
    },
  );
  Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
    apply(target, worker: Worker, args: [unknown, ...unknown[]]) {
      const message = args[0] as { t?: string; worldId?: number };
      if (message.t === "world.init" && typeof message.worldId === "number") {
        window.historyTestWorker = worker;
        window.historyTestState.worldId = message.worldId;
      }
      return Reflect.apply(target, worker, args);
    },
  });
}

test.use({ locale: "en-US", hasTouch: true });
test.setTimeout(120000);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const state: BuildToolTestState = {
      changes: [],
      commands: [],
      canvasPointers: [],
    };
    window.buildToolTestState = state;
    window.addEventListener("toolchange", (event) => {
      state.changes.push(
        (event as CustomEvent<{ id: string | null }>).detail.id,
      );
    });
    for (const type of ["pointerdown", "pointermove", "pointerup"]) {
      document.addEventListener(
        type,
        (event) => {
          if (event.target instanceof HTMLCanvasElement) {
            state.canvasPointers.push(event.type);
          }
        },
        true,
      );
    }
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(target, worker: Worker, args: [unknown, ...unknown[]]) {
        const message = args[0] as {
          t?: string;
          command?: SimWorkerCommand;
        };
        if (message.t === "world.command" && message.command) {
          state.commands.push(message.command);
        }
        return Reflect.apply(target, worker, args);
      },
    });
  });
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 844, height: 390 },
]) {
  test(`every visible group leads to a tool at ${viewport.width}px @ui @buildings`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/?test=chunk_streaming");
    await expect(page.locator("#app")).toHaveAttribute(
      "data-test-ready",
      "true",
      { timeout: 60000 },
    );
    const panel = page.locator(".build-tools__panel");
    const tile = (id: string) => panel.locator(`[data-tool-id="${id}"]`);
    for (const path of [
      ["roads", "street"],
      ["zones", "zone-residential-low"],
      ["civic", "education"],
      ["nature", "terrain", "raise"],
      ["nature", "water"],
      ["nature", "surfaces", "surfaceTile"],
    ]) {
      await page.getByRole("button", { name: "Tools", exact: true }).click();
      for (const id of path) await tile(id).click();
      if (path[0] === "civic")
        await panel.locator(".build-tools__item--building").first().click();
      await expect(panel).toBeHidden();
      await expect(page.locator(".build-tools")).toHaveAttribute(
        "data-current-tool",
        path[0] === "civic" ? /^building:/ : path.at(-1)!,
      );
      await page
        .getByRole("button", { name: "Cancel tool", exact: true })
        .click();
    }
  });
}

test("main menu is on the left and legacy panels are opt-in @ui", async ({
  page,
}) => {
  await page.goto("/?map=128&preset=plain&seed=0&trees=0");
  await expect(page.locator(".world-loading")).toBeHidden({ timeout: 60000 });
  const menu = page.getByRole("button", { name: "Game menu" });
  const hammer = page.getByRole("button", { name: "Tools", exact: true });
  await expect(menu).toBeVisible({ timeout: 60000 });
  await expect(hammer).toBeVisible();
  const menuBox = await menu.boundingBox();
  const hammerBox = await hammer.boundingBox();
  if (!menuBox || !hammerBox) throw new Error("Missing HUD buttons.");
  expect(menuBox.x).toBeLessThan(800 / 2);
  expect(hammerBox.x).toBeGreaterThan(800 / 2);
  expect(menuBox.width).toBeGreaterThanOrEqual(44);
  expect(hammerBox.width).toBeGreaterThanOrEqual(44);
  await expect(page.locator(".road-tools")).toBeHidden();
  await expect(page.locator(".terrain-tools")).toBeHidden();
});

test("tree navigation selects a street and the graph is an independent toggle @ui", async ({
  page,
}) => {
  await page.goto("/?test=chunk_streaming&developer=1");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    {
      timeout: 60000,
    },
  );
  const hammerBox = await page
    .getByRole("button", { name: "Tools", exact: true })
    .boundingBox();
  const quickButtons = page.locator(".build-tools__quick-tool");
  const demolitionBox = await quickButtons.nth(0).boundingBox();
  const eyedropperBox = await quickButtons.nth(1).boundingBox();
  if (!hammerBox || !demolitionBox || !eyedropperBox)
    throw new Error("Missing tool quick buttons.");
  expect(demolitionBox.x).toBe(hammerBox.x);
  expect(eyedropperBox.x).toBe(hammerBox.x);
  expect(demolitionBox.y).toBeGreaterThan(hammerBox.y + hammerBox.height);
  expect(eyedropperBox.y).toBeGreaterThan(
    demolitionBox.y + demolitionBox.height,
  );
  expect(Math.abs(demolitionBox.width - demolitionBox.height)).toBeLessThan(1);
  expect(Math.abs(eyedropperBox.width - eyedropperBox.height)).toBeLessThan(1);
  const hammer = page.getByRole("button", { name: "Tools", exact: true });
  const panel = page.getByRole("dialog", { name: "Tools" });
  await hammer.click();
  const box = await panel.boundingBox();
  if (!box) throw new Error("Tools panel is unavailable.");
  expect(box.width).toBe(240);
  expect(box.height).toBe(600);
  expect(
    await panel.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ),
  ).toBe("rgba(0, 0, 0, 0)");
  expect(
    await panel.evaluate(
      (element) => getComputedStyle(element).backgroundImage,
    ),
  ).toBe("none");
  await expect(page.locator(".build-tools__quick-tools")).toBeHidden();
  await expect(panel.locator(".build-tools__item")).toHaveText([
    "Roads",
    "Zones",
    "Social",
    "Nature",
  ]);
  const firstItem = panel.locator(".build-tools__item").first();
  const firstItemBox = await firstItem.boundingBox();
  if (!firstItemBox) throw new Error("Tool button is unavailable.");
  expect(Math.abs(firstItemBox.width - firstItemBox.height)).toBeLessThan(1);
  expect(
    await firstItem.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ),
  ).toBe("rgb(237, 242, 245)");
  expect(
    await panel
      .locator(".build-tools__grid")
      .evaluate(
        (element) =>
          getComputedStyle(element).gridTemplateColumns.split(" ").length,
      ),
  ).toBe(3);

  await panel.getByRole("button", { name: "Roads", exact: true }).click();
  await expect(panel.getByRole("navigation", { name: "Tool path" })).toHaveText(
    "Tools › Roads",
  );
  await expect(panel.locator(".build-tools__item")).toHaveCount(8);
  await panel.getByRole("button", { name: "Street", exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(page.locator(".build-tools")).toHaveAttribute(
    "data-current-tool",
    "street",
  );
  await expect(page.locator(".build-tools__quick-tools")).toBeHidden();
  await expect(page.locator(".tool-submenu")).toBeVisible();
  const hint = page
    .locator(".tool-submenu__label")
    .filter({ hasText: "Join roads" });
  await expect(hint).toBeVisible();
  expect(
    await hint.evaluate((label) => {
      const box = label.getBoundingClientRect();
      return (
        document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2,
        ) instanceof HTMLCanvasElement
      );
    }),
  ).toBe(true);
  expect(await page.evaluate(() => window.buildToolTestState.changes)).toEqual([
    "street",
  ]);
  const currentTool = page.getByRole("button", {
    name: "Change tool: Street",
  });
  await currentTool.click();
  await expect(panel.getByRole("navigation", { name: "Tool path" })).toHaveText(
    "Tools › Roads",
  );
  await currentTool.click();
  await expect(panel).toBeHidden();
  await currentTool.click();
  await panel.getByRole("button", { name: "Back" }).click();
  await expect(panel.getByRole("navigation", { name: "Tool path" })).toHaveText(
    "Tools",
  );
  await currentTool.click();
  await page.locator(".traffic-debug__toggle").click();
  const graph = page.getByRole("button", { name: "Road graph" });
  await expect(graph).toHaveAttribute("aria-pressed", "false");
  await graph.click();
  await expect(graph).toHaveAttribute("aria-pressed", "true");
  await expect(panel).toBeHidden();
  await expect(page.locator(".build-tools")).toHaveAttribute(
    "data-current-tool",
    "street",
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.buildToolTestState.commands.some(
          (command) => command.t === "debug.lanes" && command.enabled,
        ),
      ),
    )
    .toBe(true);
  await graph.click();
  await expect(graph).toHaveAttribute("aria-pressed", "false");
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.buildToolTestState.commands.some(
          (command) => command.t === "debug.lanes" && !command.enabled,
        ),
      ),
    )
    .toBe(true);
  expect(await page.evaluate(() => window.buildToolTestState.changes)).toEqual([
    "street",
  ]);
});

test("zone menu switches between flat zone tools and manual building lists @ui", async ({
  page,
}) => {
  await page.goto("/?test=chunk_streaming");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    {
      timeout: 60000,
    },
  );
  const hammer = page.getByRole("button", { name: "Tools", exact: true });
  const panel = page.getByRole("dialog", { name: "Tools" });
  await hammer.click();
  await panel.getByRole("button", { name: "Zones", exact: true }).click();
  const modeSwitch = panel.getByRole("switch", {
    name: "Zone or manual building mode",
  });
  await expect(modeSwitch).toBeChecked();
  for (const label of [
    "Housing · Low · Detached houses",
    "Housing · Medium · Small apartment buildings",
    "Housing · High · Large apartment buildings",
    "Commercial · Low",
    "Commercial · High",
    "Office · Low",
    "Office · High",
    "Industrial · Light",
    "Industrial · Heavy",
  ]) {
    await expect(panel.getByRole("button", { name: label })).toBeVisible();
  }
  await expect(panel.locator('[data-tool-id="zone-residential"]')).toHaveCount(
    0,
  );
  await panel
    .getByRole("button", {
      name: "Housing · Low · Detached houses",
      exact: true,
    })
    .click();
  await expect(panel).toBeHidden();
  await expect(page.locator(".build-tools")).toHaveAttribute(
    "data-current-tool",
    "zone-residential-low",
  );
  await page.getByRole("button", { name: "Cancel tool" }).click();
  await expect(page.locator(".build-tools__quick-tools")).toBeVisible();

  await hammer.click();
  await panel.getByRole("button", { name: "Zones", exact: true }).click();
  const manualModeSwitch = panel.getByRole("switch", {
    name: "Zone or manual building mode",
  });
  await manualModeSwitch.uncheck();
  await panel
    .getByRole("button", {
      name: "Housing · Low · Detached houses",
      exact: true,
    })
    .click();
  const manualBuildings = panel.locator(".build-tools__item--building");
  await expect(manualBuildings.first()).toBeVisible();
  const tiles = await manualBuildings.evaluateAll((elements) =>
    elements
      .slice(0, 4)
      .map((element) => element.getBoundingClientRect().toJSON()),
  );
  expect(tiles[0].width).toBe(tiles[0].height);
  expect(tiles[0].top).toBe(tiles[2].top);
  expect(tiles[3].top).toBeGreaterThan(tiles[0].top);
  await expect(panel.getByRole("navigation", { name: "Tool path" })).toHaveText(
    "Tools › Zones › Housing · Low · Detached houses",
  );
  await manualBuildings.first().click();
  await expect(panel).toBeHidden();
  await expect(page.locator(".build-tools")).toHaveAttribute(
    "data-current-tool",
    /^building:/,
  );
});

test("demolition switches targets without carrying a corner across modes @ui", async ({
  page,
}) => {
  await page.goto("/?test=chunk_streaming");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 60000 },
  );
  await page.locator('[data-tool-id="demolish"]').click();
  const modes = page.getByRole("radiogroup");
  await expect(modes.getByRole("radio")).toHaveCount(4);
  await expect(modes.getByRole("radio", { name: "Surface" })).toBeChecked();
  await page.mouse.click(300, 300);
  await modes.getByRole("radio", { name: "Zones" }).check();
  await expect(page.locator('[data-row="demolish-under-bridge"]')).toHaveCount(
    0,
  );
  await page.mouse.click(300, 300);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.buildToolTestState.commands.filter(
            (c) => c.t === "zone.clear" || c.t === "demolish.area",
          ).length,
      ),
    )
    .toBe(0);
  await page.mouse.click(310, 310);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.buildToolTestState.commands.filter((c) => c.t === "zone.clear")
            .length,
      ),
    )
    .toBe(1);
  await modes.getByRole("radio", { name: "Surface" }).check();
  await expect(
    page.locator('[data-row="demolish-under-bridge"]'),
  ).toBeVisible();
});

test("a failed graph toggle retains its real state and reports the error @ui", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(target, worker: Worker, args: [unknown, ...unknown[]]) {
        const message = args[0] as {
          t?: string;
          command?: SimWorkerCommand;
        };
        if (
          message.t === "world.command" &&
          message.command?.t === "debug.lanes" &&
          !message.command.enabled
        ) {
          throw new Error("Cannot update the road graph.");
        }
        return Reflect.apply(target, worker, args);
      },
    });
  });
  await page.goto("/?test=chunk_streaming&developer=1");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    {
      timeout: 60000,
    },
  );
  const panel = page.locator(".traffic-debug");
  await panel.locator(".traffic-debug__toggle").click();
  const graph = panel.getByRole("button", { name: "Road graph" });
  await graph.click();
  await expect(graph).toHaveAttribute("aria-pressed", "true");
  await graph.click();
  await expect(graph).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".game-error").getByRole("alert")).toContainText(
    "Cannot update the road graph.",
  );
  await expect(panel).toBeVisible();
  await expect(page.locator(".build-tools")).toHaveAttribute(
    "data-current-tool",
    "",
  );
});

test("portrait panel fits three columns and closing gestures never reach the world @ui", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?test=chunk_streaming");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    {
      timeout: 60000,
    },
  );
  const hammer = page.getByRole("button", { name: "Tools", exact: true });
  const panel = page.getByRole("dialog", { name: "Tools" });
  await hammer.click();
  const box = await panel.boundingBox();
  if (!box) throw new Error("Tools panel is unavailable.");
  expect(box.width).toBe(240);
  expect(box.height).toBe(844);
  await page.setViewportSize({ width: 320, height: 640 });
  const narrowBox = await panel.boundingBox();
  if (!narrowBox) throw new Error("Tools panel is unavailable.");
  expect(narrowBox.width).toBe(212);
  const buttonSizes = await panel
    .locator(".build-tools__item")
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const { width, height } = button.getBoundingClientRect();
        return { width, height };
      }),
    );
  expect(
    buttonSizes.every(({ width, height }) => width >= 44 && height >= 44),
  ).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.getByRole("button", { name: "Nature", exact: true }).click();
  await panel.getByRole("button", { name: "Terrain", exact: true }).click();
  await panel.getByRole("button", { name: "Raise", exact: true }).click();
  const currentTool = page.getByRole("button", {
    name: "Change tool: Raise",
  });
  await page.setViewportSize({ width: 320, height: 640 });
  for (const name of ["Change tool: Raise", "Cancel tool", "Undo", "Redo"]) {
    const control = page.getByRole("button", { name, exact: true });
    const controlBox = await control.boundingBox();
    if (!controlBox) throw new Error(`Missing ${name} control.`);
    expect(controlBox.width).toBeGreaterThanOrEqual(44);
    expect(controlBox.height).toBeGreaterThanOrEqual(44);
    expect(controlBox.x).toBeGreaterThanOrEqual(0);
    expect(controlBox.x + controlBox.width).toBeLessThanOrEqual(320);
  }
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCSS(
    "opacity",
    "0.4",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await currentTool.click();
  await page.touchscreen.tap(70, 400);
  await expect(panel).toBeHidden();
  let state = await page.evaluate(() => window.buildToolTestState);
  expect(state.canvasPointers).toEqual([]);
  expect(state.commands.some((command) => command.t === "terrain.edit")).toBe(
    false,
  );

  await currentTool.click();
  const session = await context.newCDPSession(page);
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { x: 45, y: 300, id: 1 },
      { x: 105, y: 400, id: 2 },
    ],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [
      { x: 65, y: 320, id: 1 },
      { x: 125, y: 420, id: 2 },
    ],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await expect(panel).toBeHidden();
  state = await page.evaluate(() => window.buildToolTestState);
  expect(state.canvasPointers).toEqual([]);
  expect(state.commands.some((command) => command.t === "terrain.edit")).toBe(
    false,
  );
});

test("reset cancels an unfinished road and unavailable history explains why @ui", async ({
  page,
}) => {
  await page.goto("/?test=chunk_streaming");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 60000 },
  );
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Tools" });
  await panel.getByRole("button", { name: "Roads", exact: true }).click();
  await panel.getByRole("button", { name: "Street", exact: true }).click();

  const undo = page.getByRole("button", { name: "Undo", exact: true });
  const redo = page.getByRole("button", { name: "Redo", exact: true });
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  const undoBox = await undo.boundingBox();
  if (!undoBox) throw new Error("Undo button is unavailable.");
  expect(undoBox.width).toBeGreaterThanOrEqual(44);
  expect(undoBox.height).toBeGreaterThanOrEqual(44);
  await page.touchscreen.tap(
    undoBox.x + undoBox.width / 2,
    undoBox.y + undoBox.height / 2,
  );
  const notice = page.locator(".game-error");
  await expect(notice.getByRole("alert")).toHaveText("Nothing to undo yet.");
  const noticeBox = await notice.boundingBox();
  if (!noticeBox) throw new Error("Toast is unavailable.");
  expect(Math.abs(noticeBox.x + noticeBox.width / 2 - 400)).toBeLessThan(1);
  await notice.getByRole("alert").click();
  await expect(notice).toBeHidden();

  await page.locator(".game-canvas").tap({ position: { x: 400, y: 400 } });
  await expect(
    page.locator('.tool-submenu [data-row="road-end-level"]'),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.buildToolTestState.commands.some(
          (command) => command.t === "road.rulers",
        ),
      ),
    )
    .toBe(true);
  await page.getByRole("button", { name: "Cancel tool" }).click();
  await expect(
    page.getByRole("button", { name: "Tools", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".build-tools")).toHaveAttribute(
    "data-current-tool",
    "",
  );
  await expect(page.locator(".tool-submenu")).toBeHidden();
  await page.touchscreen.tap(400, 350);
  const state = await page.evaluate(() => window.buildToolTestState);
  expect(state.changes).toEqual(["street", null]);
  expect(
    state.commands.some(
      (command) =>
        command.t === "road.build" ||
        command.t === "undo" ||
        command.t === "redo",
    ),
  ).toBe(false);
});

test("history follows the core across tools and rejects without changing the world @ui", async ({
  page,
}) => {
  await page.addInitScript(observeHistoryWorker);
  await page.goto("/?test=chunk_streaming");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 60000 },
  );
  const before = await page.evaluate(() =>
    structuredClone(window.historyTestState.chunks),
  );
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Tools" });
  await panel.getByRole("button", { name: "Nature", exact: true }).click();
  await panel.getByRole("button", { name: "Terrain", exact: true }).click();
  await panel.getByRole("button", { name: "Raise", exact: true }).click();
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  const redo = page.getByRole("button", { name: "Redo", exact: true });
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  await page.touchscreen.tap(400, 400);
  await expect(undo).toBeEnabled();
  await expect
    .poll(() => page.evaluate(() => window.historyTestState.deltaCount))
    .toBe(1);
  const edited = await page.evaluate(() =>
    structuredClone(window.historyTestState.chunks),
  );
  const changedChunk = Object.keys(edited).find(
    (key) =>
      before[key] &&
      JSON.stringify(before[key]) !== JSON.stringify(edited[key]),
  );
  if (!changedChunk)
    throw new Error("The terrain edit did not change a resident chunk.");

  await page.getByRole("button", { name: "Change tool: Raise" }).click();
  await panel.getByRole("button", { name: "Back" }).click();
  await panel.getByRole("button", { name: "Back" }).click();
  await panel.getByRole("button", { name: "Roads", exact: true }).click();
  await panel.getByRole("button", { name: "Street", exact: true }).click();
  await undo.click();
  await expect(undo).toBeDisabled();
  await expect(redo).toBeEnabled();
  await expect
    .poll(() => page.evaluate(() => window.historyTestState.deltaCount))
    .toBe(2);
  expect(
    await page.evaluate(
      (key) => window.historyTestState.chunks[key],
      changedChunk,
    ),
  ).toEqual(before[changedChunk]);
  await redo.click();
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();
  await expect
    .poll(() => page.evaluate(() => window.historyTestState.deltaCount))
    .toBe(3);
  expect(
    await page.evaluate(
      (key) => window.historyTestState.chunks[key],
      changedChunk,
    ),
  ).toEqual(edited[changedChunk]);

  const road = {
    path: [
      [0, 0],
      [1, 0],
      [0, 0],
    ],
    profile: "street",
    heightMode: "follow",
    level: 0,
  };
  await page.evaluate((request) => {
    window.historyTestWorker.postMessage({
      t: "world.command",
      worldId: window.historyTestState.worldId,
      command: { t: "road.preview", ...request },
    });
  }, road);
  await expect
    .poll(() => page.evaluate(() => window.historyTestState.previews.length))
    .toBe(1);
  const preview = await page.evaluate(
    () => window.historyTestState.previews[0].result,
  );
  expect(preview.status).toBe("red");
  expect(preview.reasons[0]).toEqual({
    code: "unsupported_piece",
    tiles: [[0, 0]],
  });
  await page.evaluate((request) => {
    window.historyTestWorker.postMessage({
      t: "world.command",
      worldId: window.historyTestState.worldId,
      command: { t: "road.build", ...request },
    });
  }, road);
  await expect
    .poll(() => page.evaluate(() => window.historyTestState.errors.length))
    .toBe(1);
  const rejection = await page.evaluate(
    () => window.historyTestState.errors[0],
  );
  expect(rejection.code).toBe("COMMAND_REJECTED");
  expect(rejection.reason).toEqual(preview.reasons[0]);
  await expect(page.locator(".game-error").getByRole("alert")).toContainText(
    "This road piece is not supported",
  );

  await page.evaluate(() => {
    window.historyTestWorker.postMessage({
      t: "world.command",
      worldId: window.historyTestState.worldId,
      command: {
        t: "edge.override",
        tile: [30, 30],
        edge: "north",
        wallType: "cliff",
      },
    });
  });
  await expect
    .poll(() => page.evaluate(() => window.historyTestState.errors.length))
    .toBe(2);
  expect(
    await page.evaluate(() => window.historyTestState.errors[1]),
  ).toMatchObject({
    code: "COMMAND_REJECTED",
    reason: { code: "edge_without_wall" },
  });
  await expect(page.locator(".game-error").getByRole("alert")).toContainText(
    "There is no wall on this edge",
  );

  await page.evaluate(() => {
    window.historyTestWorker.postMessage({
      t: "world.command",
      worldId: window.historyTestState.worldId,
      command: {
        t: "building.place",
        assetId: "core:building/test",
        size: [1, 1],
        origin: [100000, 100000],
        rotation: 0,
        terrace: "none",
      },
    });
  });
  await expect
    .poll(() => page.evaluate(() => window.historyTestState.errors.length))
    .toBe(3);
  expect(
    await page.evaluate(() => window.historyTestState.errors[2]),
  ).toMatchObject({
    code: "COMMAND_REJECTED",
    reason: { code: "outside_world" },
  });
  await expect(page.locator(".game-error").getByRole("alert")).toContainText(
    "Outside the map",
  );

  await page.evaluate(() => {
    window.historyTestWorker.postMessage({
      t: "world.command",
      worldId: window.historyTestState.worldId,
      command: {
        t: "road.build",
        path: [
          [10, 10],
          [11, 10],
        ],
        profile: "street",
        heightMode: "fixed",
        level: 40000,
      },
    });
  });
  await expect
    .poll(() => page.evaluate(() => window.historyTestState.errors.length))
    .toBe(4);
  expect(
    await page.evaluate(() => window.historyTestState.errors[3]),
  ).toMatchObject({
    code: "COMMAND_REJECTED",
    reason: { code: "level_out_of_range" },
  });
  await expect(page.locator(".game-error").getByRole("alert")).toContainText(
    "The selected road level is not supported",
  );

  await page.evaluate(() => {
    window.historyTestWorker.postMessage({
      t: "world.command",
      worldId: window.historyTestState.worldId,
      command: { t: "water.paint", tiles: [[100000, 100000]], add: true },
    });
  });
  await expect(page.locator(".game-error").getByRole("alert")).toContainText(
    "Outside the map",
  );
  await page.evaluate(() => {
    window.historyTestWorker.postMessage({
      t: "world.command",
      worldId: window.historyTestState.worldId,
      command: null,
    });
  });
  await expect(page.locator(".game-error").getByRole("alert")).toContainText(
    "UNSUPPORTED_MESSAGE: Expected a world command.",
  );
  await page.evaluate(() => {
    window.historyTestWorker.dispatchEvent(
      new MessageEvent("message", {
        data: {
          t: "error",
          code: "WORKER_COMMAND_FAILED",
          message: "internal road build rejected: unsupported_piece at x",
          worldId: window.historyTestState.worldId,
        },
      }),
    );
  });
  await expect(page.locator(".game-error").getByRole("alert")).toContainText(
    "WORKER_COMMAND_FAILED: internal road build rejected: unsupported_piece at x",
  );
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();
  expect(await page.evaluate(() => window.historyTestState.deltaCount)).toBe(3);
  expect(await page.evaluate(() => window.historyTestState.chunks)).toEqual(
    edited,
  );
});

test.describe("Russian rejection notices", () => {
  test.use({ locale: "ru-RU" });

  test("localizes a real WASM road rejection @ui", async ({ page }) => {
    await page.addInitScript(observeHistoryWorker);
    await page.goto("/?test=chunk_streaming");
    await expect(page.locator("#app")).toHaveAttribute(
      "data-test-ready",
      "true",
      { timeout: 60000 },
    );
    await page.evaluate(() => {
      window.historyTestWorker.postMessage({
        t: "world.command",
        worldId: window.historyTestState.worldId,
        command: {
          t: "road.build",
          path: [
            [0, 0],
            [1, 0],
            [0, 0],
          ],
          profile: "street",
          heightMode: "follow",
          level: 0,
        },
      });
    });
    await expect(page.locator(".game-error").getByRole("alert")).toContainText(
      "Этот тип участка не поддерживается",
    );
    expect(
      await page.evaluate(() => window.historyTestState.errors[0]),
    ).toMatchObject({
      code: "COMMAND_REJECTED",
      reason: { code: "unsupported_piece", tiles: [[0, 0]] },
    });
  });
});

test("build tools switch between terrain and road inputs without stale selection @ui", async ({
  page,
}) => {
  await page.goto("/?test=chunk_streaming");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    {
      timeout: 60000,
    },
  );
  const panel = page.getByRole("dialog", { name: "Tools" });
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await panel.getByRole("button", { name: "Roads", exact: true }).click();
  await panel.getByRole("button", { name: "Street", exact: true }).click();
  await expect(page.locator(".build-tools")).toHaveAttribute(
    "data-current-tool",
    "street",
  );
  expect(
    await page.evaluate(() => document.elementFromPoint(400, 400)?.tagName),
  ).toBe("CANVAS");
  await page.touchscreen.tap(400, 400);
  await expect(
    page.locator('.tool-submenu [data-row="road-end-level"]'),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.buildToolTestState.commands.some(
        (command) => command.t === "terrain.edit",
      ),
    ),
  ).toBe(false);
  await page.locator(".build-tools__current").click();
  await panel.locator(".build-tools__back").click();
  await panel.getByRole("button", { name: "Nature", exact: true }).click();
  await panel.getByRole("button", { name: "Water", exact: true }).click();
  await expect(page.locator(".build-tools")).toHaveAttribute(
    "data-current-tool",
    "water",
  );
  await expect(
    page.locator('.tool-submenu [data-row="road-end-level"]'),
  ).toHaveCount(0);
  const brush = page.locator('.tool-submenu [data-row="brush"]');
  await expect(brush.locator(".tool-submenu__value")).toHaveText("3");
  await brush.getByRole("button", { name: "Increase brush size" }).click();
  await expect(brush.locator(".tool-submenu__value")).toHaveText("5");
  await brush.getByRole("button", { name: "Decrease brush size" }).click();
  await expect(brush.locator(".tool-submenu__value")).toHaveText("3");
  await page.touchscreen.tap(400, 400);
  expect(
    await page.evaluate(() =>
      window.buildToolTestState.commands.some(
        (command) => command.t === "road.build",
      ),
    ),
  ).toBe(false);
});

test("debug tools place, size and remove trip markers and toggle road graph @ui", async ({
  page,
}) => {
  await page.addInitScript(observeHistoryWorker);
  await page.goto("/?test=chunk_streaming&developer=1");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 60000 },
  );
  const toolPanel = page.locator(".traffic-debug");
  const openDebug = async () => {
    await toolPanel.locator(".traffic-debug__toggle").click();
    await toolPanel.getByRole("tab", { name: "Markers" }).click();
  };
  await openDebug();

  const markerTools = [
    { label: "Home", kind: "home", point: [340, 300], size: 1 },
    { label: "Work", kind: "work", point: [390, 300], size: 2 },
    { label: "Shop", kind: "shop", point: [440, 300], size: 3 },
    { label: "Warehouse", kind: "depot", point: [490, 300], size: 4 },
  ] as const;
  for (const [index, markerTool] of markerTools.entries()) {
    if (index > 0) await openDebug();
    await toolPanel
      .getByRole("button", { name: markerTool.label, exact: true })
      .click();
    const sizeRow = page.locator('.tool-submenu [data-row="marker-size"]');
    let size = Number(
      await sizeRow.locator(".tool-submenu__value").innerText(),
    );
    while (size < markerTool.size) {
      await sizeRow
        .getByRole("button", { name: "Increase marker size" })
        .click();
      size++;
    }
    await expect(sizeRow.locator(".tool-submenu__value")).toHaveText(
      String(markerTool.size),
    );
    await page.touchscreen.tap(...markerTool.point);
    await expect
      .poll(() =>
        page.evaluate(() => window.historyTestState.tripMarkers.length),
      )
      .toBe(index + 1);
  }
  expect(
    await page.evaluate(() =>
      window.historyTestState.tripMarkers
        .map(({ kind, size }) => [kind, size])
        .sort(),
    ),
  ).toEqual([
    ["depot", 4],
    ["home", 1],
    ["shop", 3],
    ["work", 2],
  ]);
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "trip-markers-placed.png",
    { animations: "disabled", threshold: 0, maxDiffPixels: 0 },
  );

  await openDebug();
  await toolPanel
    .getByRole("button", { name: "Remove marker", exact: true })
    .click();
  await page.touchscreen.tap(...markerTools[0].point);
  await expect
    .poll(() => page.evaluate(() => window.historyTestState.tripMarkers.length))
    .toBe(3);

  await openDebug();
  await toolPanel.getByRole("tab", { name: "Traffic" }).click();
  const graph = toolPanel.getByRole("button", {
    name: "Road graph",
    exact: true,
  });
  await graph.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.buildToolTestState.commands.some(
          (command) => command.t === "debug.lanes" && command.enabled,
        ),
      ),
    )
    .toBe(true);
});

test.describe("Russian locale", () => {
  test.use({ locale: "ru-RU" });

  test("the tool tree uses localized labels @ui", async ({ page }) => {
    await page.goto("/?test=chunk_streaming");
    await expect(page.locator("#app")).toHaveAttribute(
      "data-test-ready",
      "true",
      { timeout: 60000 },
    );
    await page
      .getByRole("button", { name: "Инструменты", exact: true })
      .click();
    const panel = page.getByRole("dialog", { name: "Инструменты" });
    await panel.getByRole("button", { name: "Дороги", exact: true }).click();
    await expect(
      panel.getByRole("navigation", { name: "Путь инструмента" }),
    ).toHaveText("Инструменты › Дороги");
    await panel.getByRole("button", { name: "Улица", exact: true }).click();
    await expect(page.locator(".build-tools")).toHaveAttribute(
      "data-current-tool",
      "street",
    );
  });
});

test("building tool previews and places buildings with LODs @ui", async ({
  page,
}) => {
  test.setTimeout(180000);
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));
  await page.addInitScript(observeHistoryWorker);
  await page.goto("/?test=chunk_streaming&shadows=on&colorCorrection=on");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 60000 },
  );
  await page.evaluate(async () => {
    const { BuildingLayer } = await import("/src/render/building-layer.ts");
    const { SimulationClient } =
      await import("/src/bridge/simulation-client.ts");
    const createGhost = BuildingLayer.prototype.createGhost;
    BuildingLayer.prototype.createGhost = async function (...args) {
      const ghost = await createGhost.apply(this, args);
      const scene = Reflect.get(
        this,
        "scene",
      ) as import("@babylonjs/core/scene.js").Scene;
      const dithered = scene.materials.filter((material) =>
        material.pluginManager?.getPlugin("building-lod-dither"),
      );
      Reflect.set(
        window,
        "placementFogReady",
        dithered.length > 0 &&
          [
            ...dithered,
            ...[...ghost.meshes].map((mesh) => mesh.material),
          ].every((material) => material?.pluginManager?.getPlugin("fog-ring")),
      );
      Reflect.set(window, "placementLayer", this);
      Reflect.set(window, "placementGhost", ghost);
      return ghost;
    };
    const requestBuilding = SimulationClient.prototype.requestBuilding;
    SimulationClient.prototype.requestBuilding = function (...args) {
      Reflect.set(window, "placementClient", this);
      return requestBuilding.apply(this, args);
    };
  });
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  const toolPanel = page.getByRole("dialog", { name: "Tools" });
  await toolPanel.getByRole("button", { name: "Social", exact: true }).click();
  await toolPanel
    .getByRole("button", { name: "Education", exact: true })
    .click();
  const school = toolPanel.getByRole("button", {
    name: "senior school c49",
    exact: true,
  });
  await expect(
    toolPanel.locator(".build-tools__item--building").first(),
  ).toBeVisible();
  await expect
    .poll(
      () =>
        school
          .locator("img")
          .evaluate((image: HTMLImageElement) => image.naturalWidth),
      { timeout: 30000 },
    )
    .toBeGreaterThan(0);
  await school.click();
  const rotationRow = page.locator(
    '.tool-submenu [data-row="building-rotation"]',
  );
  await expect(rotationRow.locator(".tool-submenu__value")).toHaveText("0°");
  await rotationRow.getByRole("button", { name: "Rotate clockwise" }).click();
  await expect(rotationRow.locator(".tool-submenu__value")).toHaveText("90°");
  await rotationRow
    .getByRole("button", { name: "Rotate counter-clockwise" })
    .click();
  await expect(rotationRow.locator(".tool-submenu__value")).toHaveText("0°");
  const build = page.getByRole("button", { name: "Build", exact: true });
  await expect
    .poll(() => page.evaluate(() => !!Reflect.get(window, "placementGhost")))
    .toBe(true);
  expect(
    await page.evaluate(() => Reflect.get(window, "placementFogReady")),
  ).toBe(true);
  const originalOrigin = await page.evaluate((metersPerTile) => {
    const preview = [...window.buildToolTestState.commands]
      .reverse()
      .find((command) => command.t === "building.preview");
    if (!preview || preview.t !== "building.preview")
      throw new Error("Missing building preview.");
    const layer = Reflect.get(
      window,
      "placementLayer",
    ) as import("../src/render/building-layer").BuildingLayer;
    const scene = Reflect.get(
      layer,
      "scene",
    ) as import("@babylonjs/core/scene.js").Scene;
    const camera =
      scene.activeCamera as import("@babylonjs/core/Cameras/arcRotateCamera.js").ArcRotateCamera;
    camera.target.x += metersPerTile * 4;
    return [...preview.origin];
  }, GAME_CONSTANTS.grid.metersPerTile);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const preview = [...window.buildToolTestState.commands]
          .reverse()
          .find((command) => command.t === "building.preview");
        return preview?.t === "building.preview" ? preview.origin : undefined;
      }),
    )
    .not.toEqual(originalOrigin);
  await page.evaluate((metersPerTile) => {
    const layer = Reflect.get(
      window,
      "placementLayer",
    ) as import("../src/render/building-layer").BuildingLayer;
    const scene = Reflect.get(
      layer,
      "scene",
    ) as import("@babylonjs/core/scene.js").Scene;
    const camera =
      scene.activeCamera as import("@babylonjs/core/Cameras/arcRotateCamera.js").ArcRotateCamera;
    camera.target.x -= metersPerTile * 4;
  }, GAME_CONSTANTS.grid.metersPerTile);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const preview = [...window.buildToolTestState.commands]
          .reverse()
          .find((command) => command.t === "building.preview");
        return preview?.t === "building.preview" ? preview.origin : undefined;
      }),
    )
    .toEqual(originalOrigin);
  const dragToStatus = async (valid: boolean) => {
    const points = await page.evaluate(async (valid) => {
      const layer = Reflect.get(
        window,
        "placementLayer",
      ) as import("../src/render/building-layer").BuildingLayer;
      const ghost = Reflect.get(
        window,
        "placementGhost",
      ) as import("../src/render/building-layer").BuildingGhost;
      const client = Reflect.get(
        window,
        "placementClient",
      ) as import("../src/bridge/simulation-client").SimulationClient;
      const scene = Reflect.get(
        layer,
        "scene",
      ) as import("@babylonjs/core/scene.js").Scene;
      const commands = window.buildToolTestState.commands;
      const current = [...commands]
        .reverse()
        .find((command) => command.t === "building.preview");
      if (!current || current.t !== "building.preview")
        throw new Error("Missing building preview.");
      const groundAt = (x: number, y: number) =>
        scene.pick(
          x,
          y,
          (mesh) => /^chunk-/.test(mesh.name) && !mesh.name.includes("border"),
        );
      let start: { x: number; y: number; tile: number[] } | undefined;
      for (let y = 100; y < 500 && !start; y += 5) {
        for (let x = 70; x < 730; x += 5) {
          if (!scene.pick(x, y, (mesh) => ghost.meshes.has(mesh))?.hit)
            continue;
          const ground = groundAt(x, y);
          if (ground?.hit && ground.pickedPoint) {
            start = {
              x,
              y,
              tile: [
                Math.floor(ground.pickedPoint.x / 10),
                Math.floor(ground.pickedPoint.z / 10),
              ],
            };
            break;
          }
        }
      }
      if (!start) throw new Error("Building preview is not pickable.");
      const seen = new Set<string>();
      const candidates: { x: number; y: number }[] = [];
      for (let y = 100; y < 500; y += 25) {
        for (let x = 70; x < 730; x += 25) {
          candidates.push({ x, y });
        }
      }
      candidates.sort(
        (a, b) =>
          (a.x - 400) ** 2 +
          (a.y - 300) ** 2 -
          ((b.x - 400) ** 2 + (b.y - 300) ** 2),
      );
      for (const { x, y } of candidates) {
        const ground = groundAt(x, y);
        if (!ground?.hit || !ground.pickedPoint) continue;
        const origin = [
          current.origin[0] +
            Math.floor(ground.pickedPoint.x / 10) -
            start.tile[0],
          current.origin[1] +
            Math.floor(ground.pickedPoint.z / 10) -
            start.tile[1],
        ] as const;
        const key = origin.join(",");
        if (seen.has(key)) continue;
        seen.add(key);
        const result = await client.requestBuilding({ ...current, origin });
        if (result.result.valid === valid && (x !== start.x || y !== start.y))
          return { start, end: { x, y } };
      }
      throw new Error(
        "No visible building placement with the requested status.",
      );
    }, valid);
    await page.mouse.move(points.start.x, points.start.y);
    await page.mouse.down();
    await page.mouse.move(points.end.x, points.end.y, { steps: 15 });
    await page.mouse.up();
    await expect
      .poll(
        () =>
          page.evaluate((valid) => {
            const ghost = Reflect.get(
              window,
              "placementGhost",
            ) as import("../src/render/building-layer").BuildingGhost;
            return [...ghost.meshes].every((mesh) =>
              valid ? mesh.outlineColor.g === 1 : mesh.outlineColor.r === 1,
            );
          }, valid),
        { timeout: 30000 },
      )
      .toBe(true);
    if (valid) await expect(build).toBeEnabled();
    else await expect(build).toBeDisabled();
  };
  await dragToStatus(false);
  expect(await page.evaluate(() => window.historyTestState.deltaCount)).toBe(0);
  await dragToStatus(true);
  await build.click();
  await expect
    .poll(() => page.evaluate(() => window.historyTestState.deltaCount))
    .toBeGreaterThan(0);
  await expect(page.locator("#app")).toHaveAttribute(
    "data-rendered-buildings",
    "1",
    { timeout: 30000 },
  );
  expect(await page.evaluate(() => window.historyTestState.errors)).toEqual([]);
  // Lot props and cars appear once construction is over; skip to that moment.
  await page.evaluate((skipMs) => {
    const layer = Reflect.get(
      window,
      "placementLayer",
    ) as import("../src/render/building-layer").BuildingLayer;
    layer.setConstructionClock(() => performance.now() + skipMs);
  }, GAME_CONSTANTS.buildingConstruction.durationMs * 2);
  await page.waitForFunction(() => {
    const layer = Reflect.get(
      window,
      "placementLayer",
    ) as import("../src/render/building-layer").BuildingLayer;
    return layer.constructions === 0 && layer.pending === 0;
  });
  const lods = await page.evaluate(async () => {
    const { BuildingLayer } = await import("/src/render/building-layer.ts");
    const original = BuildingLayer.prototype.setViewHeight;
    const observed: {
      layer?: InstanceType<typeof BuildingLayer>;
      view?: Parameters<typeof original>;
    } = {};
    BuildingLayer.prototype.setViewHeight = function (...args) {
      Reflect.set(observed, "layer", this);
      observed.view = args;
      original.call(this, ...args);
    };
    try {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      const { layer, view } = observed;
      if (!layer || !view)
        throw new Error("Building layer did not receive camera updates.");
      const chunks = Reflect.get(layer, "chunks") as Map<
        string,
        {
          anchor: import("@babylonjs/core/Meshes/transformNode.js").TransformNode;
        }[]
      >;
      const node = [...chunks.values()].flat()[0];
      if (!node) throw new Error("Missing placed building.");
      const renderList = node.anchor
        .getScene()
        .getLightByName("terrain-sun")
        ?.getShadowGenerator()
        ?.getShadowMap()?.renderList;
      if (!renderList) throw new Error("Missing shared shadow map.");
      const shadowCasters = () =>
        renderList
          .filter((mesh) => mesh.isDescendantOf(node.anchor))
          .map((mesh) => mesh.name);
      const sample = (
        height: number,
        buildingThreshold?: number,
        propThreshold?: number,
        vehicleThreshold?: number,
        viewportHeight = 600,
      ) => {
        original.call(
          layer,
          height,
          viewportHeight,
          buildingThreshold,
          propThreshold,
          vehicleThreshold,
        );
        const meshes = node.anchor
          .getChildMeshes()
          .filter((mesh) => mesh.isEnabled() && mesh.getTotalIndices() > 0);
        const buildingMeshes = meshes.filter(
          (mesh) =>
            !mesh.name.includes("-prop-") &&
            !mesh.name.includes("-vehicle-") &&
            !/-lod\d-tree-/.test(mesh.name),
        );
        return {
          triangles: meshes.reduce(
            (sum, mesh) => sum + mesh.getTotalIndices() / 3,
            0,
          ),
          buildingTriangles: buildingMeshes.reduce(
            (sum, mesh) => sum + mesh.getTotalIndices() / 3,
            0,
          ),
          props: meshes.filter((mesh) => mesh.name.includes("-prop-")).length,
          cars: meshes.filter((mesh) => mesh.name.includes("-vehicle-")).length,
          propTriangles: meshes
            .filter((mesh) => mesh.name.includes("-prop-"))
            .reduce((sum, mesh) => sum + mesh.getTotalIndices() / 3, 0),
          carTriangles: meshes
            .filter((mesh) => mesh.name.includes("-vehicle-"))
            .reduce((sum, mesh) => sum + mesh.getTotalIndices() / 3, 0),
        };
      };
      const near = sample(1);
      const nearCasters = shadowCasters();
      const far = sample(600, undefined, undefined, undefined, 320);
      const farCasters = shadowCasters();
      const litLod1 = node.anchor
        .getChildMeshes()
        .filter((mesh) => /-LOD1-(facade|surfaces)$/.test(mesh.name))
        .every(
          (mesh) =>
            mesh.receiveShadows &&
            mesh.lightSources.some((light) => light.name === "building-fill"),
        );
      const restored = sample(1);
      const decorationOnly = sample(100, 200, 70, 200);
      const billboardOnly = sample(100, 200, 40, 200);
      sample(1);
      const vehicleOnly = sample(100, 200, 200, 40);
      sample(1);
      const buildingOnly = sample(100, 40, 200, 200);
      original.call(layer, ...view);
      return {
        near,
        far,
        restored,
        decorationOnly,
        billboardOnly,
        vehicleOnly,
        buildingOnly,
        nearCasters,
        farCasters,
        litLod1,
      };
    } finally {
      BuildingLayer.prototype.setViewHeight = original;
    }
  });
  expect(lods.near.props).toBeGreaterThan(0);
  expect(lods.nearCasters.some((name) => name.endsWith("_walls"))).toBe(true);
  expect(lods.farCasters).toHaveLength(2);
  expect(
    lods.farCasters.every((name) => /-LOD1-(facade|surfaces)$/.test(name)),
  ).toBe(true);
  expect(lods.litLod1).toBe(true);
  expect(lods.near.cars).toBeGreaterThan(0);
  // Far lot decoration and parked cars are drawn by shared chunk batches.
  expect(lods.far.props).toBe(0);
  expect(lods.far.cars).toBe(0);
  expect(lods.far.buildingTriangles).toBeGreaterThan(0);
  expect(lods.far.buildingTriangles).toBeLessThan(lods.near.buildingTriangles);
  expect(lods.far.triangles).toBeLessThan(lods.near.triangles);
  expect(lods.restored).toEqual(lods.near);
  expect(lods.decorationOnly.propTriangles).toBeLessThan(
    lods.near.propTriangles,
  );
  expect(lods.decorationOnly.carTriangles).toBe(lods.near.carTriangles);
  expect(lods.billboardOnly.propTriangles).toBe(0);
  expect(lods.billboardOnly.carTriangles).toBe(lods.near.carTriangles);
  expect(lods.billboardOnly.buildingTriangles).toBe(
    lods.near.buildingTriangles,
  );
  expect(lods.decorationOnly.buildingTriangles).toBe(
    lods.near.buildingTriangles,
  );
  expect(lods.vehicleOnly.carTriangles).toBeLessThan(lods.near.carTriangles);
  expect(lods.vehicleOnly.propTriangles).toBe(lods.near.propTriangles);
  expect(lods.vehicleOnly.buildingTriangles).toBe(lods.near.buildingTriangles);
  expect(lods.buildingOnly.buildingTriangles).toBeLessThan(
    lods.near.buildingTriangles,
  );
  expect(lods.buildingOnly.propTriangles).toBe(lods.near.propTriangles);
  expect(lods.buildingOnly.carTriangles).toBe(lods.near.carTriangles);
  const waitForBuildingRender = async () => {
    await page.evaluate(async () => {
      const layer = Reflect.get(
        window,
        "placementLayer",
      ) as import("../src/render/building-layer").BuildingLayer;
      const scene = Reflect.get(
        layer,
        "scene",
      ) as import("@babylonjs/core/scene.js").Scene;
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      await new Promise<void>((resolve) => scene.executeWhenReady(resolve));
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    });
  };
  await waitForBuildingRender();
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "building-tool-placed.png",
    { animations: "disabled", timeout: 20000 },
  );
  await page.evaluate(async () => {
    const { BuildingLayer } = await import("/src/render/building-layer.ts");
    const setViewHeight = BuildingLayer.prototype.setViewHeight;
    Reflect.set(window, "originalBuildingSetViewHeight", setViewHeight);
    BuildingLayer.prototype.setViewHeight = function (
      _height,
      viewportHeight,
      _buildingThreshold,
      propThreshold,
      vehicleThreshold,
    ) {
      setViewHeight.call(
        this,
        95,
        viewportHeight,
        100,
        propThreshold,
        vehicleThreshold,
      );
    };
  });
  await waitForBuildingRender();
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "building-tool-lod-transition.png",
    { animations: "disabled", timeout: 20000 },
  );
  await page.evaluate(async () => {
    const { BuildingLayer } = await import("/src/render/building-layer.ts");
    const setViewHeight = Reflect.get(
      window,
      "originalBuildingSetViewHeight",
    ) as typeof BuildingLayer.prototype.setViewHeight;
    BuildingLayer.prototype.setViewHeight = function (
      height,
      viewportHeight,
      _buildingThreshold,
      propThreshold,
      vehicleThreshold,
    ) {
      setViewHeight.call(
        this,
        height,
        viewportHeight,
        1,
        propThreshold,
        vehicleThreshold,
      );
    };
  });
  await waitForBuildingRender();
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "building-tool-lod1.png",
    { animations: "disabled", timeout: 20000 },
  );
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await toolPanel.getByRole("button", { name: "Social", exact: true }).click();
  await toolPanel
    .getByRole("button", { name: "Education", exact: true })
    .click();
  await school.click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const ghost = Reflect.get(
          window,
          "placementGhost",
        ) as import("../src/render/building-layer").BuildingGhost;
        return [...ghost.meshes].every((mesh) => !mesh.isDisposed());
      }),
    )
    .toBe(true);
  await page.getByRole("button", { name: "Build multiple" }).click();
  await dragToStatus(true);
  await build.click();
  await expect(page.locator("#app")).toHaveAttribute(
    "data-rendered-buildings",
    "2",
    { timeout: 30000 },
  );
  await expect(page.locator(".build-tools")).toHaveAttribute(
    "data-current-tool",
    "building:core:building/senior_school_c49",
  );
  await expect(
    page.getByRole("button", { name: "Build multiple" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Build multiple" }).click();
  await dragToStatus(true);
  const tap = await page.evaluate(() => {
    const layer = Reflect.get(
      window,
      "placementLayer",
    ) as import("../src/render/building-layer").BuildingLayer;
    const ghost = Reflect.get(
      window,
      "placementGhost",
    ) as import("../src/render/building-layer").BuildingGhost;
    const scene = Reflect.get(
      layer,
      "scene",
    ) as import("@babylonjs/core/scene.js").Scene;
    for (let y = 100; y < 500; y += 5)
      for (let x = 70; x < 730; x += 5) {
        if (
          scene.pick(x, y, (mesh) => ghost.meshes.has(mesh))?.hit &&
          scene.pick(
            x,
            y,
            (mesh) =>
              /^chunk-/.test(mesh.name) && !mesh.name.includes("border"),
          )?.hit
        )
          return { x, y };
      }
    throw new Error("Building preview is not pickable.");
  });
  await page.touchscreen.tap(tap.x, tap.y);
  await expect(page.locator("#app")).toHaveAttribute(
    "data-rendered-buildings",
    "3",
    { timeout: 30000 },
  );
  await expect(page.locator(".build-tools")).toHaveAttribute(
    "data-current-tool",
    "",
  );
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await toolPanel.getByRole("button", { name: "Social", exact: true }).click();
  await toolPanel
    .getByRole("button", { name: "Education", exact: true })
    .click();
  await school.click();
  await page.getByRole("button", { name: "Cancel tool" }).click();
  await expect(page.locator(".build-tools")).toHaveAttribute(
    "data-current-tool",
    "",
  );
  await expect(page.locator("#app")).toHaveAttribute(
    "data-rendered-buildings",
    "3",
  );
  expect(consoleErrors).toEqual([]);
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 844, height: 390 },
]) {
  test(`developer drawer, marker and background Rec at ${viewport.width}px @ui @traffic`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(180000);
    await page.setViewportSize(viewport);
    await page.addInitScript(() =>
      localStorage.setItem(
        "vgdev.graphics-settings",
        JSON.stringify({ developerTools: false }),
      ),
    );
    await page.goto("/?map=128&preset=plain&seed=42&trees=0&trafficDebug=1");
    await expect(page.locator("#app")).toHaveAttribute(
      "data-world-status",
      "ready",
      { timeout: 90000 },
    );
    await expect(page.locator(".world-loading")).toBeHidden({ timeout: 90000 });
    const drawer = page.locator(".traffic-debug");
    const strip = drawer.locator(".traffic-debug__toggle");
    const metrics = () =>
      page.evaluate(
        () =>
          window.buildToolTestState.commands.filter(
            (c) => c.t === "debug.traffic",
          ).length,
      );
    const settings = async (enabled: boolean) => {
      await page.locator("#main-menu").click();
      await page.locator(".pause-menu__settings").click();
      await page
        .getByRole("checkbox", { name: "Developer tools" })
        .setChecked(enabled);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      expect(
        await page.evaluate(
          () =>
            JSON.parse(localStorage.getItem("vgdev.graphics-settings")!)
              .developerTools,
        ),
      ).toBe(enabled);
    };
    await expect(drawer).toBeHidden();
    expect(await metrics()).toBe(0);
    await settings(true);
    await expect(strip).toContainText("FPS");
    await strip.click();
    await expect.poll(metrics, { timeout: 15000 }).toBeGreaterThan(0);
    for (const name of ["Traffic", "Scene", "Recording", "Markers"]) {
      await drawer.getByRole("tab", { name }).click();
      await expect(drawer.getByRole("tabpanel", { name })).toBeVisible();
      const bounds = await drawer.boundingBox();
      expect(bounds!.height).toBeLessThanOrEqual(
        viewport.height * (viewport.width < viewport.height ? 0.5 : 0.6) + 1,
      );
      await page.screenshot({ path: testInfo.outputPath(name + ".png") });
    }
    await drawer.getByRole("button", { name: "Home", exact: true }).click();
    await expect(strip).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator('[data-row="marker-size"]')).toBeVisible();
    await page.touchscreen.tap(viewport.width / 2, viewport.height / 2);
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.buildToolTestState.commands.some(
            (c) => c.t === "debug.marker.place",
          ),
        ),
      )
      .toBe(true);
    await page.getByRole("button", { name: "Cancel tool" }).click();
    await strip.click();
    await drawer.getByRole("tab", { name: "Recording" }).click();
    await drawer
      .getByRole("button", { name: "Start performance recording" })
      .click();
    await strip.click();
    await page.waitForTimeout(1500);
    await drawer
      .getByRole("button", { name: "Stop performance recording" })
      .click();
    const log = page.locator(".perf-log__text");
    const csv = await log.inputValue();
    expect(csv).toMatch(/^t_s,.*graphics_current/m);
    await page.locator(".perf-log__actions button").last().click();
    await strip.click();
    await drawer.getByRole("button", { name: "Last recording" }).click();
    await expect(log).toHaveValue(csv);
    await page.locator(".perf-log__actions button").last().click();
    await drawer.getByRole("tab", { name: "Traffic" }).click();
    await settings(false);
    await expect(drawer).toBeHidden();
    const stopped = await metrics();
    await page.waitForTimeout(
      GAME_CONSTANTS.traffic.debugRefreshIntervalMs * 2,
    );
    expect(await metrics()).toBe(stopped);
  });
}
