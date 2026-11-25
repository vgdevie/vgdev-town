import { expect, test } from "@playwright/test";

test("simulated terrain streams through the mesh worker", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/?test=chunk_streaming");
  await expect(page.locator("#app")).toHaveAttribute("data-test-ready", "true");
  expect(errors).toEqual([]);
});
