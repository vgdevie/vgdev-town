import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./visual-tests",
  timeout: 60_000,
  use: {
    baseURL: process.env.STUDIO_TEST_URL ?? "http://127.0.0.1:4181",
    headless: true,
  },
});
