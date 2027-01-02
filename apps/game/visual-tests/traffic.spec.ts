import { expect, test } from "@playwright/test";
import type {
  MainToSimWorkerMessage,
  WorkerToMainMessage,
} from "@vgdev/shared";
import {
  enableDeveloperTools,
  waitForNextRenderedFrame,
} from "./render-helpers";

test("loaded routes already contain traffic and HUD controls pause and resume the clock @traffic @ui", async ({
  page,
}, testInfo) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem(
      "vgdev.graphics-settings",
      JSON.stringify({ tripIntensity: 1.75 }),
    );
    window.Worker = new Proxy(window.Worker, {
      construct(target, args, newTarget) {
        const worker = Reflect.construct(target, args, newTarget) as Worker;
        if (args[1]?.name !== "sim-worker") return worker;
        let sequence = 0;
        const post = worker.postMessage.bind(worker);
        worker.postMessage = (message: MainToSimWorkerMessage) => {
          if (
            message.t === "world.command" &&
            message.command.t === "sim.intensity"
          ) {
            const root = document.querySelector<HTMLElement>("#app");
            if (!root) throw new Error("Missing application root.");
            root.dataset.tripIntensity = String(message.command.value);
          }
          post(message);
        };
        worker.addEventListener(
          "message",
          ({ data }: MessageEvent<WorkerToMainMessage>) => {
            if (data.t !== "vehicles.frame") return;
            const root = document.querySelector<HTMLElement>("#app");
            if (!root) throw new Error("Missing application root.");
            if (sequence === 0) {
              root.dataset.firstTrafficCount = String(data.count);
              root.dataset.firstGameTime = String(data.gameTimeSeconds);
              const values = new Float64Array(data.buffer);
              let minX = Infinity;
              let maxX = -Infinity;
              let minZ = Infinity;
              let maxZ = -Infinity;
              const stride = values.length / data.count;
              for (let offset = 0; offset < values.length; offset += stride) {
                minX = Math.min(minX, values[offset]);
                maxX = Math.max(maxX, values[offset]);
                minZ = Math.min(minZ, values[offset + 2]);
                maxZ = Math.max(maxZ, values[offset + 2]);
              }
              root.dataset.firstTrafficSpan = String(
                Math.max(maxX - minX, maxZ - minZ),
              );
            }
            root.dataset.simTime = String(data.gameTimeSeconds);
            root.dataset.simPositions = JSON.stringify([
              ...new Float64Array(data.buffer),
            ]);
            root.dataset.simFrame = String(++sequence);
          },
        );
        return worker;
      },
    });
  });
  await page.goto("/?map=128&preset=plain&seed=42");
  const app = page.locator("#app");
  await expect(app).toHaveAttribute("data-first-traffic-count", /^\d+$/, {
    timeout: 90000,
  });
  expect(
    Number(await app.getAttribute("data-first-traffic-count")),
  ).toBeGreaterThan(8);
  expect(
    Number(await app.getAttribute("data-first-traffic-span")),
  ).toBeGreaterThan(400);
  await expect(app).toHaveAttribute("data-first-game-time", "105");
  await expect(app).toHaveAttribute("data-trip-intensity", "1.75");
  await page.getByRole("button", { name: "Mini-map", exact: true }).click();
  const clock = page.locator(".mini-map__time");
  await expect(clock).toBeVisible();
  await expect(clock).toHaveText(/^\d{2}:\d{2}$/);
  const pause = page.getByRole("button", { name: "Pause time", exact: true });
  await expect(pause).toHaveText("");
  await pause.click();
  const firstFrame = Number(await app.getAttribute("data-sim-frame"));
  await expect
    .poll(async () => Number(await app.getAttribute("data-sim-frame")))
    .toBeGreaterThan(firstFrame + 3);
  const pausedTime = await app.getAttribute("data-sim-time");
  const pausedPositions = await app.getAttribute("data-sim-positions");
  const pausedClock = await clock.textContent();
  if (pausedTime === null || pausedPositions === null || pausedClock === null) {
    throw new Error("Missing paused simulation state.");
  }
  const speed = page.getByRole("button", { name: "Double speed", exact: true });
  await speed.click();
  await expect(speed).toHaveAttribute("aria-pressed", "true");
  const nextFrame = Number(await app.getAttribute("data-sim-frame"));
  await expect
    .poll(async () => Number(await app.getAttribute("data-sim-frame")))
    .toBeGreaterThan(nextFrame + 6);
  await expect(app).toHaveAttribute("data-sim-time", pausedTime);
  await expect(app).toHaveAttribute("data-sim-positions", pausedPositions);
  await expect(clock).toHaveText(pausedClock);
  await page.screenshot({ path: testInfo.outputPath("time-controls.png") });
  await page.getByRole("button", { name: "Resume time", exact: true }).click();
  await expect
    .poll(async () => Number(await app.getAttribute("data-sim-time")))
    .toBeGreaterThan(Number(pausedTime));
  await speed.click();
  await expect(speed).toHaveAttribute("aria-pressed", "false");
  expect(errors).toEqual([]);
});

test("traffic debug layers and screenshot mode use Worker data @traffic @ui", async ({
  page,
}, testInfo) => {
  test.setTimeout(120000);
  await page.addInitScript(() => {
    const commands: MainToSimWorkerMessage[] = [];
    Object.assign(window, { trafficDebugCommands: commands });
    window.Worker = new Proxy(window.Worker, {
      construct(target, args, newTarget) {
        const worker = Reflect.construct(target, args, newTarget) as Worker;
        if (args[1]?.name !== "sim-worker") return worker;
        const post = worker.postMessage.bind(worker);
        worker.postMessage = (message: MainToSimWorkerMessage) => {
          if (message.t === "world.command") commands.push(message);
          post(message);
        };
        return worker;
      },
    });
  });
  await enableDeveloperTools(page);
  await page.goto("/?map=128&preset=plain&seed=42&trafficDebug=1");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-world-status",
    "ready",
    { timeout: 90000 },
  );

  const panel = page.getByRole("region", { name: "Developer tools" });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("button", { name: "Road graph" })).toBeVisible();
  await expect(panel.locator(".traffic-debug__stat").first()).toContainText(
    "Vehicles",
  );
  const routes = panel
    .locator(".traffic-debug__stat")
    .filter({ hasText: "Routes" });
  await expect(routes).toContainText("nodes", { timeout: 90000 });
  await expect(routes).toContainText("max wait");
  await expect(page.locator(".world-loading")).toBeHidden({ timeout: 90000 });
  await routes.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: testInfo.outputPath("traffic-debug-panel.png"),
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as typeof window & {
            trafficDebugCommands: MainToSimWorkerMessage[];
          }
        ).trafficDebugCommands.some(
          (message) =>
            message.t === "world.command" &&
            message.command.t === "debug.traffic" &&
            message.command.layers.includes("counters"),
        ),
      ),
    )
    .toBe(true);

  await panel.getByRole("button", { name: "Congestion" }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as typeof window & {
            trafficDebugCommands: MainToSimWorkerMessage[];
          }
        ).trafficDebugCommands.some(
          (message) =>
            message.t === "world.command" &&
            message.command.t === "debug.traffic" &&
            message.command.layers.includes("load"),
        ),
      ),
    )
    .toBe(true);
  await panel.getByRole("button", { name: "Road graph" }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as typeof window & {
            trafficDebugCommands: MainToSimWorkerMessage[];
          }
        ).trafficDebugCommands.some(
          (message) =>
            message.t === "world.command" &&
            message.command.t === "debug.lanes" &&
            message.command.enabled,
        ),
      ),
    )
    .toBe(true);
  await panel.getByRole("button", { name: "Screenshot mode" }).click();
  await expect(page.locator("#app")).toHaveAttribute(
    "data-traffic-screenshot",
    "true",
  );
  await expect(page.locator(".main-menu-button")).toBeHidden();
  await panel.getByRole("button", { name: "Screenshot mode" }).click();
  await expect(page.locator("#app")).not.toHaveAttribute(
    "data-traffic-screenshot",
  );
});

test("traffic frames follow rendering without queuing behind a slow worker @traffic", async ({
  page,
}) => {
  test.setTimeout(120000);
  await page.addInitScript(() => {
    const state = {
      requests: 0,
      views: 0,
      inFlight: 0,
      maximumInFlight: 0,
      delayedFrames: 0,
    };
    Object.assign(window, { trafficFrameTest: state });
    window.Worker = new Proxy(window.Worker, {
      construct(target, args, newTarget) {
        const worker = Reflect.construct(target, args, newTarget) as Worker;
        if (args[1]?.name !== "sim-worker") return worker;
        const post = worker.postMessage.bind(worker);
        worker.postMessage = (message: MainToSimWorkerMessage) => {
          if (message.t === "world.command") {
            if (message.command.t === "view.update") state.views++;
            if (message.command.t === "vehicles.request") {
              state.requests++;
              state.inFlight++;
              state.maximumInFlight = Math.max(
                state.maximumInFlight,
                state.inFlight,
              );
            }
          }
          post(message);
        };
        const delayed = new WeakSet<Event>();
        worker.addEventListener(
          "message",
          (event: MessageEvent<WorkerToMainMessage>) => {
            if (event.data.t !== "vehicles.frame") return;
            if (!delayed.has(event) && state.delayedFrames < 3) {
              state.delayedFrames++;
              event.stopImmediatePropagation();
              const response = new MessageEvent("message", {
                data: event.data,
              });
              delayed.add(response);
              setTimeout(() => worker.dispatchEvent(response), 300);
              return;
            }
            state.inFlight--;
          },
        );
        return worker;
      },
    });
  });
  await page.goto("/?test=traffic_transit");
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const state = (
            window as typeof window & {
              trafficFrameTest: {
                requests: number;
                views: number;
                maximumInFlight: number;
                delayedFrames: number;
              };
            }
          ).trafficFrameTest;
          if (state.maximumInFlight > 1)
            throw new Error("Vehicle frame requests accumulated.");
          return state.delayedFrames === 3 && state.requests > state.views + 5;
        }),
      { timeout: 90000 },
    )
    .toBe(true);
});

test("generated regional traffic moves across the camera view @traffic", async ({
  page,
}, testInfo) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.addInitScript(() => {
    window.Worker = new Proxy(window.Worker, {
      construct(target, args, newTarget) {
        const worker = Reflect.construct(target, args, newTarget) as Worker;
        if (args[1]?.name !== "sim-worker") return worker;
        let previous: number[][] = [];
        worker.addEventListener(
          "message",
          ({ data }: MessageEvent<WorkerToMainMessage>) => {
            if (data.t !== "vehicles.frame") return;
            const frame = new Float64Array(data.buffer);
            const nearby: number[][] = [];
            for (let i = 0; i < frame.length; i += 5) {
              const [x, , z] = frame.subarray(i, i + 3);
              if (Math.hypot(x - 280, z) <= 70) nearby.push([x, z]);
            }
            if (
              nearby.some(([x, z]) =>
                previous.some(([lastX, lastZ]) => {
                  const distance = Math.hypot(x - lastX, z - lastZ);
                  return distance > 0.05 && distance < 10;
                }),
              )
            ) {
              document
                .querySelector("#app")
                ?.setAttribute("data-live-transit", "moving");
            }
            previous = nearby;
          },
        );
        return worker;
      },
    });
  });
  await page.goto("/?test=traffic_transit");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 90000 },
  );
  await expect(page.locator("#app")).toHaveAttribute(
    "data-live-transit",
    "moving",
    { timeout: 90000 },
  );
  await expect(page.locator(".debug-overlay")).toHaveAttribute(
    "data-vehicle-draw-calls",
    /^([1-9]|1[0-3])$/,
  );
  await waitForNextRenderedFrame(page);
  await page
    .locator(".game-canvas")
    .screenshot({ path: testInfo.outputPath("traffic-transit.png") });
  expect(errors).toEqual([]);
});

test("city freight travels between markers on a player-built street @traffic", async ({
  page,
}, testInfo) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/?test=traffic_city");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    {
      timeout: 90000,
    },
  );
  await expect(page.locator(".debug-overlay")).toHaveAttribute(
    "data-vehicle-draw-calls",
    /^([1-9]|1[0-3])$/,
  );
  await waitForNextRenderedFrame(page);
  await page
    .locator(".game-canvas")
    .screenshot({ path: testInfo.outputPath("traffic-city.png") });
  expect(errors).toEqual([]);
});

test("low-poly vehicles render at a deterministic four-way junction @traffic", async ({
  page,
}) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/?test=traffic_intersection");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 90000 },
  );
  await expect(page.locator(".debug-overlay")).toHaveAttribute(
    "data-vehicle-draw-calls",
    "4",
  );
  await expect(page.locator(".debug-overlay")).toContainText("Traffic draws4");
  await waitForNextRenderedFrame(page);
  expect(errors).toEqual([]);
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "traffic-intersection.png",
    {
      animations: "disabled",
      threshold: 0,
      maxDiffPixels: 0,
      timeout: 30000,
    },
  );
  expect(errors).toEqual([]);
});

test("congestion overlay shows lane speed ratios @traffic", async ({
  page,
}) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/?test=traffic_congestion&lanes=1");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 90000 },
  );
  await waitForNextRenderedFrame(page);
  expect(errors).toEqual([]);
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "traffic-congestion.png",
    {
      animations: "disabled",
      threshold: 0,
      maxDiffPixels: 0,
      timeout: 30000,
    },
  );
  expect(errors).toEqual([]);
});
