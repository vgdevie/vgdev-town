import { expect, test } from "@playwright/test";

const fogRingFixture = "/?test=fog_ring&map=128&preset=river-valley&seed=42&trees=100";

for (const { feature, focus } of [
  { feature: "river", focus: "" },
  { feature: "highway", focus: "&focus=22,-64" },
]) {
  test(`${feature} continues through the generated fog ring @chunks`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (
        message.type() === "error" ||
        message.text().includes("GPUValidationError")
      )
        errors.push(message.text());
    });
    await page.goto(`${fogRingFixture}${focus}`);
    await expect(page.locator("#app")).toHaveAttribute(
      "data-test-ready",
      "true",
      { timeout: 90_000 },
    );
    await expect(page.locator(".game-canvas")).toHaveScreenshot(
      `fog-ring-${feature}.png`,
      {
        animations: "disabled",
        threshold: 0,
        maxDiffPixels: 0,
        timeout: 30_000,
      },
    );
    expect(errors).toEqual([]);
  });
}

test("new maps retain the mini-map after chunk buffers transfer to the mesh worker @chunks", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (
      message.type() === "error" ||
      message.text().includes("GPUValidationError")
    )
      errors.push(message.text());
  });
  await page.goto("/?map=128&preset=plain&seed=0&trees=0");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-world-status",
    "ready",
    { timeout: 90_000 },
  );
  await expect(page.locator(".mini-map")).toBeVisible();
  await page.locator(".mini-map__toggle").click();
  await expect(page.locator(".mini-map__canvas")).toBeVisible();
  expect(errors).toEqual([]);
});

test("simulated terrain streams through the mesh worker @chunks", async ({
  page,
}) => {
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

test("generated preset and seed scenes render without browser errors @chunks", async ({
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
