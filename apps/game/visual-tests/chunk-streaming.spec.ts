import { expect, test } from "@playwright/test";

test("simulated terrain streams through the mesh worker", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/?test=chunk_streaming");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 90_000 },
  );
  expect(errors).toEqual([]);
});

test("generated preset and seed scenes render without browser errors", async ({
  page,
}) => {
  test.setTimeout(600_000);
  const presets = ["plain", "coast", "river-valley", "mountains"];
  const seeds = ["0", "42", "18446744073709551615"];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  for (const preset of presets) {
    for (const seed of seeds) {
      await page.goto(
        `/?test=chunk_streaming&map=128&preset=${preset}&seed=${seed}`,
      );
      await expect(page.locator("#app")).toHaveAttribute(
        "data-test-ready",
        "true",
        { timeout: 60_000 },
      );
      await expect(page.locator("#app")).toHaveAttribute(
        "data-world-status",
        "ready",
      );
    }
  }
  expect(errors).toEqual([]);
});
