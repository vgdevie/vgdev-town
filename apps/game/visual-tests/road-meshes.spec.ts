import { expect, test } from "@playwright/test";

for (const scene of [
  "road_surfaces",
  "road_lanes",
  "road_bridges",
  "road_connections",
  "road_median_diagonal",
  "road_ramp_river",
  "road_highway_mountains",
  "road_highway_median_ramp",
  "road_auxiliary_lanes",
]) {
  for (const camera of scene === "road_bridges" ? [0, 1, 2] : [0]) {
    test(`${scene} chunk meshes, camera ${camera}`, async ({ page }) => {
      test.setTimeout(90000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await page.goto(
        `/?test=${scene === "road_lanes" ? "road_surfaces" : scene}&camera=${camera}` +
          (scene === "road_bridges"
            ? "&shadows=on"
            : scene === "road_lanes"
              ? "&lanes=1"
              : ""),
      );
      await expect(page.locator("#app")).toHaveAttribute(
        "data-test-ready",
        "true",
        { timeout: 60000 },
      );
      await page.mouse.move(400, 300);
      await page.mouse.wheel(
        0,
        scene === "road_median_diagonal" ||
          scene === "road_ramp_river" ||
          scene === "road_highway_mountains" ||
          scene === "road_highway_median_ramp"
          ? -150
          : 300,
      );
      await page.waitForTimeout(500);
      expect(errors).toEqual([]);
      await expect(page.locator(".game-canvas")).toHaveScreenshot(
        scene === "road_bridges"
          ? `road-bridges-${camera}.png`
          : scene === "road_connections"
            ? "road-connections.png"
            : scene === "road_median_diagonal"
              ? "road-median-diagonal.png"
              : scene === "road_ramp_river"
                ? "road-ramp-river.png"
                : scene === "road_highway_mountains"
                  ? "road-highway-mountains.png"
                  : scene === "road_highway_median_ramp"
                    ? "road-highway-median-ramp.png"
                    : scene === "road_auxiliary_lanes"
                      ? "road-auxiliary-lanes.png"
                      : scene === "road_lanes"
                        ? "road-lanes.png"
                        : "road-surfaces.png",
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
}

for (const [name, focus] of [
  ["ramp-90", "-11,3"],
  ["ramp-45", "-4,3"],
  ["street-turn", "-6,-12"],
  ["street-t", "2,-12"],
  ["street-regional-t", "9,2"],
  ["chunk-border-turn", "0,11"],
] as const) {
  test(`road junction corners: ${name}`, async ({ page }) => {
    test.setTimeout(90000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.goto(`/?test=road_junction_corners&focus=${focus}`);
    await expect(page.locator("#app")).toHaveAttribute(
      "data-test-ready",
      "true",
      { timeout: 60000 },
    );
    await page.mouse.move(400, 300);
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(500);
    expect(errors).toEqual([]);
    await expect(page.locator(".game-canvas")).toHaveScreenshot(
      `road-junction-${name}.png`,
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

for (const level of [0, 1, 2]) {
  test(`road levels: selected ${level}`, async ({ page }) => {
    test.setTimeout(120000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.goto(`/?test=road_levels&level=${level}&shadows=on`);
    await expect(page.locator("#app")).toHaveAttribute(
      "data-test-ready",
      "true",
      { timeout: 90000 },
    );
    await page.mouse.move(400, 300);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(500);
    expect(errors).toEqual([]);
    await expect(page.locator(".game-canvas")).toHaveScreenshot(
      `road-level-${level}.png`,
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
