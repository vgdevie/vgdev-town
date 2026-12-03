import { expect, test } from "@playwright/test";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

test("road tools expose the palette and build with two taps", async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    const state: {
      commands: {
        t: string;
        id?: string;
        origin?: unknown;
        rotation?: number;
        profile?: string;
        path?: unknown[];
      }[];
    } = {
      commands: [],
    };
    Object.assign(window, { roadToolTestState: state });
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(target, worker: Worker, args: [unknown, ...unknown[]]) {
        const message = args[0] as {
          t?: string;
          command?: { t: string; profile?: string; path?: unknown[] };
        };
        if (message.t === "world.command" && message.command)
          state.commands.push(message.command);
        return Reflect.apply(target, worker, args);
      },
    });
  });
  await page.goto("/?test=chunk_streaming");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 60000 },
  );
  const tools = page.getByRole("region", { name: "Roads" });
  await tools.locator("summary").click();
  await expect(tools.locator(".road-tools__profile")).toHaveCount(8);
  await tools.getByLabel("Highway", { exact: true }).click();
  await expect(tools.getByLabel("Highway", { exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(tools.getByLabel("Height")).toHaveValue("follow");
  await expect(tools.getByLabel("Under bridge")).not.toBeChecked();
  await tools.getByLabel("Height").selectOption("fixed");
  const levelSelect = tools.locator(".road-tools__options select").nth(1);
  await expect(levelSelect).toBeVisible();
  await expect(levelSelect.locator("option")).toHaveCount(2);
  await tools.getByLabel("Height").selectOption("follow");

  const canvas = page.locator("canvas");
  await page.touchscreen.tap(195, 600);
  await expect(tools.getByRole("status")).toContainText("Choose a direction");
  await expect(page.locator(".road-ruler__mark").first()).toBeVisible();
  await page.touchscreen.tap(195, 550);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as {
            roadToolTestState: {
              commands: { t: string; profile?: string; path?: unknown[] }[];
            };
          }
        ).roadToolTestState.commands.some(
          (command) =>
            command.t === "road.build" &&
            command.profile === "highway" &&
            (command.path?.length ?? 0) > 1,
        ),
      ),
    )
    .toBe(true);
  await expect(tools.getByRole("status")).toHaveAttribute(
    "data-state",
    /green|yellow|red/,
    { timeout: 15000 },
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as {
            roadToolTestState: {
              commands: {
                t: string;
                profile?: string;
                path?: unknown[];
              }[];
            };
          }
        ).roadToolTestState.commands.some(
          (command) =>
            command.t === "road.preview" &&
            command.profile === "highway" &&
            (command.path?.length ?? 0) > 1,
        ),
      ),
    )
    .toBe(true);
  await tools.getByRole("button", { name: "Undo", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as {
            roadToolTestState: { commands: { t: string }[] };
          }
        ).roadToolTestState.commands.some((command) => command.t === "undo"),
      ),
    )
    .toBe(true);

  await tools.getByLabel("Template").selectOption("diamond");
  await tools.getByLabel("Rotation").selectOption("90");
  await tools.getByRole("button", { name: "Place template" }).click();
  await expect(tools.getByRole("status")).toContainText(
    "Choose the template anchor",
  );
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Game canvas is unavailable.");
  await page.touchscreen.tap(195, 600);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as {
            roadToolTestState: {
              commands: {
                t: string;
                id?: string;
                rotation?: number;
              }[];
            };
          }
        ).roadToolTestState.commands.some(
          (command) =>
            command.t === "template.place" &&
            command.id === "diamond" &&
            command.rotation === 90,
        ),
      ),
    )
    .toBe(true);

  const session = await context.newCDPSession(page);
  const buildCount = await page.evaluate(
    () =>
      (
        window as unknown as {
          roadToolTestState: { commands: { t: string }[] };
        }
      ).roadToolTestState.commands.filter(
        (command) => command.t === "road.build",
      ).length,
  );
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { x: box.x + box.width / 3, y: box.y + box.height / 2 },
      { x: box.x + (box.width * 2) / 3, y: box.y + box.height / 2 },
    ],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  expect(
    await page.evaluate(
      () =>
        (
          window as unknown as {
            roadToolTestState: { commands: { t: string }[] };
          }
        ).roadToolTestState.commands.filter(
          (command) => command.t === "road.build",
        ).length,
    ),
  ).toBe(buildCount);
});
