import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./pwa-tests",
  testMatch: "**/*.spec.ts",
  outputDir: "./pwa-test-results",
  workers: 1,
  retries: 0,
  reporter: [["html", { outputFolder: "pwa-report", open: "never" }]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:4189",
    launchOptions: {
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
  },
  webServer: {
    command: "node pwa-tests/server.mjs",
    url: "http://127.0.0.1:4189",
    reuseExistingServer: false,
  },
});
