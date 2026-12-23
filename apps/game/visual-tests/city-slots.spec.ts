import { expect, test } from "@playwright/test";

test("three saved cities can be selected on the planet or from the city list @ui", async ({
  page,
}) => {
  const errors: string[] = [];
  test.setTimeout(60_000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator("#new-game-menu")).toBeVisible({ timeout: 30_000 });
  await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("vgdev-town", 2);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("world-slot");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction("world-slot", "readwrite");
    const store = transaction.objectStore("world-slot");
    const cities = [
      ["city-coast", "Coast City", 10, 0],
      ["city-east", "East City", 10, 8],
      ["city-south", "South City", 10, 16],
    ] as const;
    for (const [id, name, lat, lon] of cities) {
      store.put(
        {
          version: 2,
          id,
          name,
          createdAt: "2026-12-23T00:00:00.000Z",
          updatedAt: "2026-12-23T00:00:00.000Z",
          thumbnail: "",
          metadata: {
            generatorFingerprint: "vgdev-town-generator-b21-2026-12-08",
            worldJson: {
              version: 1,
              type: "finite",
              bounds: { min_x: 0, min_z: 0, max_x: 127, max_z: 127 },
              sea_level: 0,
              source: { kind: "generated", seed: "42", preset: "coast" },
              planet: { lat, lon },
            },
            chunks: [],
          },
        },
        `city:${id}`,
      );
    }
    store.put("city-coast", "current-city");
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    database.close();
  });
  await page.reload();
  await expect(page.locator("#new-game-menu")).toBeVisible({ timeout: 30_000 });
  const expectFocusedMarker = async (id: string) => {
    const marker = page.locator(
      `.city-planet-menu__marker[data-city-id="${id}"]`,
    );
    await expect(marker).toHaveAttribute("aria-pressed", "true");
    await expect(marker).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(
        () =>
          marker.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return Math.hypot(
              rect.x + rect.width / 2 - innerWidth / 2,
              rect.y + rect.height / 2 - innerHeight * 0.58,
            );
          }),
        { timeout: 15_000 },
      )
      .toBeLessThan(2);
  };
  await expectFocusedMarker("city-coast");
  await page.getByRole("button", { name: "Menu options" }).click();
  const cities = page.locator(".new-game-menu__city");
  await expect(cities).toHaveCount(3);
  const cityControlRects = () =>
    page.evaluate(() =>
      ["#previous-city", "#selected-city", "#next-city"].map((selector) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (!element) throw new Error(`Missing menu control: ${selector}`);
        return element.getBoundingClientRect().toJSON();
      }),
    );
  const initialControlRects = await cityControlRects();

  const coast = page.locator('.new-game-menu__city[data-city-id="city-coast"]');
  await expect(coast).toHaveAttribute("aria-pressed", "true");
  const east = page.locator('.new-game-menu__city[data-city-id="city-east"]');
  await east.click();
  await expect(east).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#world-loading-title")).toContainText("East City");
  await expect(page.locator("#world-loading-cancel")).toBeVisible();
  expect(await cityControlRects()).toEqual(initialControlRects);
  await expect(page.locator("#menu-options-panel")).toBeHidden();
  await expectFocusedMarker("city-east");

  const southMarker = page.locator(
    '.city-planet-menu__marker[data-city-id="city-south"]',
  );
  await expect(southMarker).toBeVisible();
  await southMarker.click();
  const south = page.locator('.new-game-menu__city[data-city-id="city-south"]');
  await expect(south).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#world-loading-title")).toContainText(
    "South City",
  );
  expect(await cityControlRects()).toEqual(initialControlRects);
  await expectFocusedMarker("city-south");
  await page.setViewportSize({ width: 844, height: 390 });
  await expectFocusedMarker("city-south");
  expect(errors).toEqual([]);
});
