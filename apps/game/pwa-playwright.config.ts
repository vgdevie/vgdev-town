import { defineConfig, devices } from "@playwright/test";
import { testPort } from "../../tools/testing/test-ports.mjs";

const pwaPort = testPort(2);
const pwaUrl = `http://127.0.0.1:${pwaPort}`;
export default defineConfig({
  testDir: "./pwa-tests",
  testMatch: "**/*.spec.ts",
  outputDir: "./pwa-test-results",
  workers: 1,
  retries: 0,
  reporter: [["html", { outputFolder: "pwa-report", open: "never" }]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: pwaUrl,
    launchOptions: {
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
  },
  webServer: {
    command: "node pwa-tests/server.mjs",
    url: pwaUrl,
    reuseExistingServer: false,
  },
});
