import { expect, test } from "@playwright/test";
import { waitForNextRenderedFrame } from "./render-helpers";

// Mesh details are covered by road-scene-golden.test.ts. Keep pixel references
// for materials, shadows, lane overlays and level highlighting.
const showcases = [
  { scene: "road_surfaces", image: "road-surfaces", zoom: 300 },
  {
    scene: "road_surfaces&lanes=1",
    image: "road-lanes",
    zoom: 300,
  },
  { scene: "road_bridges&shadows=on", image: "road-bridges-0", zoom: 300 },
  {
    scene: "road_bridge_junctions&lanes=1&shadows=on",
    image: "road-bridge-junctions",
    zoom: 300,
  },
  {
    scene: "road_bridge_junctions&lanes=1&shadows=on&focus=-2,6",
    image: "road-bridge-corner-ramp",
    zoom: -900,
  },
  { scene: "road_auxiliary_lanes", image: "road-auxiliary-lanes", zoom: 300 },
  {
    scene: "road_highway_ramp_fork&focus=-4,2",
    image: "M5-30-highway-ramp-fork",
    zoom: -600,
  },
  {
    scene: "road_highway_ramp_fork&focus=4,2",
    image: "M5-30-highway-ramp-merge",
    zoom: -600,
  },
  {
    scene: "road_highway_ramp_split&lanes=1&focus=0,1",
    image: "M5-31-highway-ramp-split",
    zoom: -600,
  },
  {
    scene: "road_highway_ramp_split&lanes=1&focus=6,1",
    image: "M5-31-highway-ramp-merge",
    zoom: -600,
  },
  {
    scene: "road_junction_corners&focus=-11,3",
    image: "road-junction-ramp-90",
    zoom: -600,
  },
  { scene: "road_levels&level=1&shadows=on", image: "road-level-1", zoom: 300 },
  {
    scene: "road_levels&level=1&focus=-9,13",
    image: "road-level-1-ramp-turns-west",
    zoom: -900,
  },
  {
    scene: "road_levels&level=1&focus=9,13",
    image: "road-level-1-ramp-turns-east",
    zoom: -900,
  },
  {
    scene: "road_ramp_diagonal_bridge&focus=-6,-6",
    image: "road-ramp-diagonal-bridge-crossing",
    zoom: -900,
  },
  {
    scene: "road_ramp_diagonal_bridge&focus=4,5&rotate=90",
    image: "road-ramp-diagonal-bridge-northwest",
    zoom: -900,
  },
  {
    scene: "road_bridge_crossing&focus=-5,-3",
    image: "road-bridge-crossing-upper-first",
    zoom: -900,
  },
  {
    scene: "road_bridge_crossing&focus=5,4&rotate=90",
    image: "road-bridge-crossing-lower-first",
    zoom: -900,
  },
];

for (const { scene, image, zoom } of showcases) {
  test(`${image} visual showcase @roads`, async ({ page }) => {
    test.setTimeout(120000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.goto(`/?test=${scene}&camera=0`);
    await expect(page.locator("#app")).toHaveAttribute(
      "data-test-ready",
      "true",
      { timeout: 90000 },
    );
    await page.mouse.move(400, 300);
    await page.mouse.wheel(0, zoom);
    await waitForNextRenderedFrame(page);
    expect(errors).toEqual([]);
    await expect(page.locator(".game-canvas")).toHaveScreenshot(
      `${image}.png`,
      {
        animations: "disabled",
        threshold: 0,
        maxDiffPixels: 0,
        timeout: 30000,
      },
    );
    expect(errors).toEqual([]);
  });
}
