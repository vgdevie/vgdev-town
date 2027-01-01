import { createRequire } from "node:module";
import path from "node:path";
import { test, expect } from "@playwright/test";
const { PNG } = createRequire(
  path.resolve(process.cwd(), "../../tools/building-description/cli.mjs"),
)("pngjs");

test("vacant zones keep a visible tile grid @buildings", async ({
  page,
}, info) => {
  test.slow();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && /shader|compilation/i.test(m.text()))
      errors.push(m.text());
  });
  await page.goto("/?map=128&preset=plain&seed=0&trees=0");
  const tools = page.getByRole("button", { name: "Tools", exact: true });
  await expect(tools).toBeVisible({ timeout: 60000 });
  await expect(page.locator(".world-loading")).toBeHidden({ timeout: 60000 });
  await tools.click();
  const panel = page.getByRole("dialog", { name: "Tools" });
  await panel.getByRole("button", { name: "Zones", exact: true }).click();
  await panel
    .getByRole("button", {
      name: "Housing · Low · Detached houses",
      exact: true,
    })
    .click();
  await page.mouse.click(389, 195);
  await page.mouse.click(412, 385);
  await page.getByRole("button", { name: "Cancel tool" }).click();
  // Sample an interior patch, away from HUD, outer edges and corner outlines.
  // Grass alone is yellow-green, the old opaque fill was fully saturated,
  // and only the tile grid makes repeated narrow dark lines inside the patch.
  await expect
    .poll(
      async () => {
        const { data, width } = PNG.sync.read(
          await page.screenshot({ path: info.outputPath("zones.png") }),
        );
        let tinted = 0;
        let grid = 0;
        for (let y = 240; y < 300; y++) {
          for (let x = 340; x < 460; x++) {
            const i = 4 * (y * width + x);
            const contrast = data[i + 1] - data[i];
            if (contrast > 32 && contrast < 85 && data[i + 2] > data[i])
              tinted++;
            if (data[i + 1] + 15 < Math.min(data[i - 7], data[i + 9])) grid++;
          }
        }
        return tinted > 5000 && grid > 100;
      },
      { timeout: 20000 },
    )
    .toBe(true);
  expect(errors).toEqual([]);
});
