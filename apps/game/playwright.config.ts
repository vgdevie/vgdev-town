import { defineConfig, devices } from "@playwright/test";
import os from "node:os";
import { testPort } from "../../tools/testing/test-ports.mjs";

const preview = !!process.env.CI;
const primaryPort = testPort();
const sourcePort = testPort(1);
// These specs exercise dev-only behavior or import source modules in the browser.
const sourceSpecs =
  /(?:chunk-seams|dev-pwa|grid-basic|intersection-window|lot-billboards|road-planner|terrain-history|touch-camera|wall-road-worker|water-worker)\.spec\.ts$/;
const primaryUrl = `http://127.0.0.1:${primaryPort}`;
const sourceUrl = `http://127.0.0.1:${sourcePort}`;

export default defineConfig({
  testDir: "./visual-tests",
  fullyParallel: true,
  workers: Math.min(4, os.availableParallelism()),
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [
    [process.env.QUIET_TESTS ? "dot" : "list"],
    ["json", { outputFile: "test-results/visual-results.json" }],
    ["html", { open: "never" }],
    ["../../tools/testing/slow-reporter.mjs"],
  ],
  snapshotPathTemplate: "{testDir}/{testFilePath}-snapshots/{arg}{ext}",
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 800, height: 600 },
    deviceScaleFactor: 1,
    baseURL: primaryUrl,
    launchOptions: {
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
  },
  projects: preview
    ? [
        { name: "preview", testIgnore: sourceSpecs },
        { name: "source", testMatch: sourceSpecs, use: { baseURL: sourceUrl } },
      ]
    : undefined,
  webServer: [
    {
      command: `vite ${preview ? "preview " : ""}--host 127.0.0.1 --port ${primaryPort} --strictPort`,
      url: primaryUrl,
      reuseExistingServer: !preview,
    },
    ...(preview
      ? [
          {
            command: `vite --host 127.0.0.1 --port ${sourcePort} --strictPort`,
            url: sourceUrl,
            reuseExistingServer: false,
          },
        ]
      : []),
  ],
});
