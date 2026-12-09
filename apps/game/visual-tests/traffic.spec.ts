import { expect, test } from "@playwright/test";
import { waitForNextRenderedFrame } from "./render-helpers";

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
