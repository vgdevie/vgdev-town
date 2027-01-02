import { enableDeveloperTools } from "./render-helpers";
/** White world of information layers: gradient snapshots and leaving it again. */
import { expect, test, type Page } from "@playwright/test";

async function open(page: Page, query: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(query);
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 120_000 },
  );
  return errors;
}

for (const [name, scene] of [
  ["flat", "road_surfaces"],
  ["river-bridge", "road_ramp_river"],
  ["slopes", "chunk_seams"],
  ["cliffs", "cliff_corners"],
] as const) {
  test(`white world snapshot ${name} @walls @terrain`, async ({ page }) => {
    test.setTimeout(180_000);
    const errors = await open(page, `/?test=${scene}&shadows=on&info=white`);
    // The colors reach white over the transition.
    await page.waitForTimeout(1000);
    await expect(page).toHaveScreenshot(`info-white-${name}.png`, {
      maxDiffPixelRatio: 0.01,
      timeout: 30_000,
    });
    expect(errors).toEqual([]);
  });
}

test("the debug switch enters and leaves the white world @ui @chunks", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await enableDeveloperTools(page);
  await page.goto("/?map=128&preset=river-valley&seed=0");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-world-status",
    "ready",
    { timeout: 90_000 },
  );
  await page.locator(".traffic-debug__toggle").click();
  await page.getByRole("tab", { name: "Scene" }).click();
  const toggle = page.getByTestId("info-white-toggle");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(3000);
  await page.screenshot({ path: testInfo.outputPath("white-city.png") });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await page.waitForTimeout(1000);
  expect(errors).toEqual([]);
});
