import { expect, test } from "@playwright/test";
import type {
  MainToSimWorkerMessage,
  WorkerToMainMessage,
} from "@vgdev/shared";
import { waitForNextRenderedFrame } from "./render-helpers";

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
    /^[1-8]$/,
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
    /^[1-8]$/,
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
