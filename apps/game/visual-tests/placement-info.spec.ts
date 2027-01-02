import { enableDeveloperTools } from "./render-helpers";
import { test, expect } from "@playwright/test";

for (const viewport of [
  { width: 390, height: 844 },
  { width: 844, height: 390 },
]) {
  test(`manual school, house and factory show a clear placement forecast at ${viewport.width}px @ui @buildings`, async ({
    page,
  }) => {
    test.setTimeout(180000);
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...args) {
        if (message?.command?.t === "building.preview") {
          const [x, z] = message.command.origin;
          Reflect.set(window, "flattenSite", () =>
            this.postMessage({
              t: "world.command",
              worldId: message.worldId,
              command: {
                t: "terrain.edit",
                op: "flatten",
                area: {
                  kind: "area",
                  min: [x - 4, z - 4],
                  max: [x + 8, z + 8],
                },
                amount: 1,
                sharp: true,
              },
            }),
          );
        }
        return Reflect.apply(post, this, [message, ...args]);
      };
    });
    await enableDeveloperTools(page);
    await page.goto("/?map=128&preset=plain&seed=0&trees=0");
    const panel = page.locator(".build-tools__panel");
    const info = page.locator(".placement-info");
    const tile = (id: string) => panel.locator(`[data-tool-id="${id}"]`);
    for (const [group, folder, asset, label] of [
      ["civic", "education", "school_large", "Capacity, students"],
      ["zones", "zone-residential-low", "01_quince", "Capacity"],
      ["zones", "zone-industrial-low", "industry_small", "Job capacity"],
    ]) {
      await page
        .getByRole("button", { name: "Tools", exact: true })
        .click({ timeout: 60000 });
      await tile(group).click();
      if (group === "zones") await panel.getByRole("switch").uncheck();
      await tile(folder).click();
      await tile("building:core:building/" + asset).click();
      await expect(info).toContainText(label);
      if (group === "civic") {
        await expect(info.locator("output")).toHaveText(
          "The terrain cannot support this building",
        );
        await page.evaluate(() => Reflect.get(window, "flattenSite")());
      }
      await expect(info.locator("output")).toHaveText("No road access", {
        timeout: 15000,
      });
      // The ghost can finish loading and rebuild its controls between awaits.
      // Measure the entire layout in one frame.
      const layout = await info.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const buttons = (selector: string) =>
          Array.from(document.querySelectorAll(selector), (button) =>
            button.getBoundingClientRect().toJSON(),
          );
        return {
          box: box.toJSON(),
          rotation: buttons(
            '.tool-submenu [data-row="building-rotation"] button',
          ),
          confirm: buttons(
            '.tool-submenu [data-row="building-confirm"] button',
          ),
          debug: buttons(".traffic-debug__toggle"),
        };
      });
      const { box, rotation, confirm, debug } = layout;
      expect(rotation).toHaveLength(2);
      expect(confirm).toHaveLength(1);
      if (viewport.width < viewport.height)
        expect(box.height).toBeLessThanOrEqual(viewport.height / 4);
      for (const button of [...rotation, ...confirm, ...debug]) {
        expect(button.width).toBeGreaterThan(0);
        expect(
          box.right <= button.left ||
            button.bottom <= box.top ||
            box.bottom <= button.top,
        ).toBe(true);
      }
      await page
        .getByRole("button", { name: "Cancel tool", exact: true })
        .click();
      await expect(info).toBeHidden();
    }
  });
}
