import { expect, test, type Page } from "@playwright/test";

const cityNames = [
  "Київ",
  "Львів",
  "Одеса",
  "Харків",
  "Дніпро",
  "Вишгород",
  "Чернігів",
  "Запоріжжя",
  "Кривий Ріг",
  "Біла Церква",
  "Івано-Франківськ",
  "Кам’янець-Подільський",
  "Ки́їв",
  "München",
  "New York",
  "San Francisco",
  "Newcastle upon Tyne",
  "Черкаси",
  "Луцьк",
  "Ужгород",
  "Кропивницький",
  "Кременчук",
  "Ізмаїл",
  "Boryspil",
  "Ivano-Frankivsk",
  "London",
  "Los Angeles",
  "Târgu Mureș",
  "São Paulo",
  "St. John's",
  "Antananarivo",
];

async function seedCities(page: Page, names: string[]) {
  await page.goto("/");
  await expect(page.locator("#new-game-menu")).toBeVisible({
    timeout: 30_000,
  });
  await page.evaluate((names) => {
    const request = indexedDB.open("vgdev-town", 2);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("world-slot");
    };
    return new Promise<void>((resolve, reject) => {
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction("world-slot", "readwrite");
        const store = transaction.objectStore("world-slot");
        names.forEach((name, index) => {
          const id = `layout-city-${index}`;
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
                  source: {
                    kind: "generated",
                    seed: String(42 + index),
                    preset: "coast",
                  },
                  planet: { lat: 10, lon: index * 4 },
                },
                chunks: [],
              },
            },
            `city:${id}`,
          );
        });
        store.put("layout-city-0", "current-city");
        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      };
    });
  }, names);
  await page.reload();
  await expect(page.locator("#new-game-menu")).toBeVisible({
    timeout: 30_000,
  });
}

test("the menu presents fixed controls and preserves the empty-city flow @ui", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator("#new-game-menu")).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    page.getByRole("heading", { name: "VGDev Town", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".compass-button")).toBeHidden();
  const planet = page.locator(".city-planet-menu__canvas");
  await expect(planet).toHaveCSS("image-rendering", "pixelated");
  await expect(planet).toHaveAttribute("width", "195");
  await expect(planet).toHaveAttribute("height", "422");
  const headingAndFps = await page.evaluate(() => {
    const heading = document
      .querySelector(".new-game-menu__brand")
      ?.getBoundingClientRect();
    const fps = document
      .querySelector(".debug-overlay")
      ?.getBoundingClientRect();
    if (!heading || !fps)
      throw new Error("Missing menu heading or FPS overlay.");
    return { headingTop: heading.top, fpsBottom: fps.bottom };
  });
  expect(headingAndFps.headingTop).toBeGreaterThanOrEqual(
    headingAndFps.fpsBottom,
  );
  await expect(page.locator("#menu-options")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(page.locator("#menu-music")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(page.locator("#previous-city")).toBeHidden();
  await expect(page.locator("#next-city")).toBeHidden();
  const emptySignCenter = await page
    .locator("#selected-city")
    .evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return rect.x + rect.width / 2;
    });
  expect(emptySignCenter).toBeCloseTo(195, 1);
  await expect(page.locator(".new-game-menu__cities")).toBeHidden();
  await expect(page.locator("#selected-city")).toHaveAccessibleName("New city");
  await expect(page.locator("#selected-city")).toHaveCSS(
    "background-color",
    "rgb(32, 52, 42)",
  );
  await page.locator("#selected-city").click();
  await expect(page.locator(".new-game-menu__form")).toBeVisible();
  await expect(page.locator(".new-game-menu__city")).toHaveCount(0);

  await page.locator("#menu-options").click();
  await expect(page.locator(".new-game-menu__panel")).toBeHidden();
  await page.locator("#menu-options").click();
  await expect(page.locator(".new-game-menu__panel")).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.locator(".graphics-panel")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a single saved city keeps the center sign aligned in both orientations @ui", async ({
  page,
}) => {
  await seedCities(page, ["Kyiv"]);
  await expect(page.locator("#previous-city")).toBeHidden();
  await expect(page.locator("#next-city")).toBeHidden();

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    const center = await page.locator("#selected-city").evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return rect.x + rect.width / 2;
    });
    expect(center).toBeCloseTo(viewport.width / 2, 1);
  }
});

test("Russian UI labels preserve the fixed city-control grid @ui", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "language", {
      configurable: true,
      get: () => "ru-RU",
    });
  });
  await seedCities(page, ["Київ", "San Francisco"]);
  await expect(page.locator("html")).toHaveAttribute("lang", "ru");

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    const controls = await page.evaluate(() =>
      ["#previous-city", "#selected-city", "#next-city"].map((selector) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (!element) throw new Error(`Missing menu control: ${selector}`);
        const rect = element.getBoundingClientRect();
        return {
          centerX: rect.x + rect.width / 2,
          width: rect.width,
          height: rect.height,
        };
      }),
    );
    expect(controls[1]?.centerX).toBeCloseTo(viewport.width / 2, 1);
    expect(controls.map(({ width, height }) => [width, height])).toEqual([
      [48, 48],
      [viewport.width === 390 ? 254 : 312, 60],
      [48, 48],
    ]);
  }
});

test("the city sign stays fixed during 40-character and wide-glyph scrolling @ui", async ({
  page,
}) => {
  const names = ["W".repeat(40), "界".repeat(20)];
  const viewports = [
    { width: 320, height: 568 },
    { width: 568, height: 320 },
  ];

  for (const name of names) {
    await seedCities(page, [name]);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const viewport = page.locator(".new-game-menu__city-name-viewport");
    const track = page.locator(".new-game-menu__city-name");
    const sign = page.locator("#selected-city");
    await expect(sign).toHaveAttribute("aria-label", `Continue to ${name}`);

    for (const size of viewports) {
      await page.setViewportSize(size);
      await expect(viewport).toHaveClass(
        /new-game-menu__city-name-viewport--overflow/,
      );
      const before = await sign.evaluate((element) =>
        element.getBoundingClientRect().toJSON(),
      );
      await page.waitForTimeout(1300);
      const transform = await track.evaluate(
        (element) => getComputedStyle(element).transform,
      );
      await page.waitForTimeout(120);
      await expect
        .poll(() =>
          track.evaluate((element) => getComputedStyle(element).transform),
        )
        .not.toBe(transform);
      const after = await sign.evaluate((element) =>
        element.getBoundingClientRect().toJSON(),
      );
      expect(after).toEqual(before);
    }
  }

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(
    page.locator(".new-game-menu__city-name-viewport"),
  ).not.toHaveClass(/new-game-menu__city-name-viewport--overflow/);
  await expect(page.locator("#selected-city")).toHaveAttribute(
    "aria-label",
    `Continue to ${names[1]}`,
  );
});

test("a one-pixel name overflow activates text scrolling without resizing the sign @ui", async ({
  page,
}) => {
  await seedCities(page, ["A"]);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const viewport = page.locator(".new-game-menu__city-name-viewport");
  const sign = page.locator("#selected-city");
  const before = await sign.evaluate((element) =>
    element.getBoundingClientRect().toJSON(),
  );
  await viewport.evaluate((element) => {
    const track = element.querySelector<HTMLElement>(
      ".new-game-menu__city-name",
    );
    if (!track) throw new Error("Missing city name track.");
    element.style.width = `${track.scrollWidth - 1}px`;
  });
  await expect(viewport).toHaveClass(
    /new-game-menu__city-name-viewport--overflow/,
  );
  const overflow = await viewport.evaluate((element) => {
    const track = element.querySelector<HTMLElement>(
      ".new-game-menu__city-name",
    );
    if (!track) throw new Error("Missing city name track.");
    return track.scrollWidth - element.clientWidth;
  });
  expect(overflow).toBe(1);
  const offset = () =>
    viewport.locator(".new-game-menu__city-name").evaluate((element) => {
      return new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;
    });
  await expect.poll(offset).toBe(-1);
  await expect.poll(offset).toBe(0);
  expect(
    await sign.evaluate((element) => element.getBoundingClientRect().toJSON()),
  ).toEqual(before);
});

test("city switching remains usable during background loading and a rotation with a cutout @ui", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    const postMessage = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message?.t !== "world.init")
        return postMessage.call(this, message, ...args);
    };
  });
  const longName = "W".repeat(40);
  const shortName = "Київ";
  await page.setViewportSize({ width: 390, height: 844 });
  await seedCities(page, [shortName, longName]);
  const sign = page.locator("#selected-city");
  const track = page.locator(".new-game-menu__city-name");
  const loading = page.locator(".world-loading--background");
  const rects = () =>
    page
      .locator("#previous-city, #selected-city, #next-city")
      .evaluateAll((controls) =>
        controls.map((element) => element.getBoundingClientRect().toJSON()),
      );
  const portraitRow = await rects();

  await page.keyboard.press("Tab");
  await expect(page.locator("#menu-options")).toBeFocused();
  await expect(page.locator("#menu-options")).toHaveCSS(
    "background-color",
    "rgb(255, 243, 166)",
  );
  for (let index = 0; index < 20; index++) {
    await page.keyboard.press("ArrowRight");
    await expect(sign).toHaveAccessibleName(`Continue to ${longName}`);
    await expect(loading).toBeVisible();
    expect(await rects()).toEqual(portraitRow);
    await page.keyboard.press("ArrowLeft");
    await expect(sign).toHaveAccessibleName(`Continue to ${shortName}`);
    expect(await rects()).toEqual(portraitRow);
  }

  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() =>
      track.evaluate((element) => {
        return new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;
      }),
    )
    .toBeLessThan(0);
  expect(await rects()).toEqual(portraitRow);

  const insets = { top: 8, right: 8, bottom: 24, left: 80 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
  const viewport = { width: 568, height: 320 };
  await page.setViewportSize(viewport);
  await expect(sign).toHaveAccessibleName(`Continue to ${longName}`);
  await expect(sign.locator(".new-game-menu__city-name-viewport")).toHaveClass(
    /new-game-menu__city-name-viewport--overflow/,
  );
  const controls = page.locator(
    ".new-game-menu__brand, #menu-options, #menu-music, #previous-city, #selected-city, #next-city, .world-loading--background",
  );
  for (const { x, y, right, bottom } of await controls.evaluateAll((elements) =>
    elements.map((element) => element.getBoundingClientRect().toJSON()),
  )) {
    expect(x).toBeGreaterThanOrEqual(insets.left);
    expect(y).toBeGreaterThanOrEqual(insets.top);
    expect(right).toBeLessThanOrEqual(viewport.width - insets.right);
    expect(bottom).toBeLessThanOrEqual(viewport.height - insets.bottom);
  }
  const layout = await page.evaluate(() => {
    const loading = document.querySelector(".world-loading--background");
    const options = document.querySelector("#menu-options");
    const row = document.querySelector(".new-game-menu__city-controls");
    if (!loading || !options || !row)
      throw new Error("Missing menu layout elements.");
    return {
      loadingTop: loading.getBoundingClientRect().top,
      loadingBottom: loading.getBoundingClientRect().bottom,
      optionsBottom: options.getBoundingClientRect().bottom,
      rowTop: row.getBoundingClientRect().top,
    };
  });
  expect(layout.loadingTop).toBeGreaterThanOrEqual(layout.optionsBottom);
  expect(layout.loadingBottom).toBeLessThanOrEqual(layout.rowTop);

  await page.locator("#menu-options").click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const panel = page.locator("#menu-options-panel");
  await expect(panel).toHaveCSS("color", "rgb(38, 54, 52)");
  const panelRect = await panel.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    return { left, right };
  });
  expect(panelRect.left).toBeGreaterThanOrEqual(insets.left);
  expect(panelRect.right).toBeLessThanOrEqual(viewport.width - insets.right);
  await page.keyboard.press("Escape");
  await page.locator("#previous-city").click();
  await expect(sign).toHaveAccessibleName(`Continue to ${shortName}`);
  await expect
    .poll(() =>
      track.evaluate((element) => {
        return new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;
      }),
    )
    .toBe(0);
  await page.locator("#world-loading-cancel").click();
  await expect(loading).toBeHidden();
});

test("only the latest prepared city enters and owns its autosave @ui @chunks", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    const original = Worker.prototype.postMessage;
    const blocked = new Map<string, Worker>();
    const seeds = new WeakMap<Worker, string>();
    Worker.prototype.postMessage = function (message, ...args) {
      const app = document.querySelector<HTMLElement>("#app");
      if (message?.t === "world.init" && app) {
        const seed = String(message.source.seed);
        seeds.set(this, seed);
        app.dataset.startedSeed = seed;
        if (seed !== "44") {
          blocked.set(seed, this);
          return;
        }
      }
      if (
        message?.t === "world.command" &&
        message.command.t === "sim.speed" &&
        app
      ) {
        app.dataset.preparedSpeed = `${seeds.get(this)}:${message.command.value}`;
      }
      return original.call(this, message, ...args);
    };
    window.addEventListener("release-stale-city-errors", () => {
      for (const worker of blocked.values()) {
        worker.dispatchEvent(
          new MessageEvent("message", {
            data: { t: "error", code: "WASM_PANIC", message: "Stale load" },
          }),
        );
      }
    });
  });

  const readSaves = () =>
    page.evaluate(
      () =>
        new Promise<{ current: string; updatedAt: string[] }>(
          (resolve, reject) => {
            const open = indexedDB.open("vgdev-town", 2);
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const database = open.result;
              const transaction = database.transaction("world-slot");
              const store = transaction.objectStore("world-slot");
              const current = store.get("current-city");
              const cities = [0, 1, 2].map((i) =>
                store.get(`city:layout-city-${i}`),
              );
              transaction.onerror = () => reject(transaction.error);
              transaction.oncomplete = () => {
                database.close();
                resolve({
                  current: current.result,
                  updatedAt: cities.map((city) => city.result.updatedAt),
                });
              };
            };
          },
        ),
    );

  await seedCities(page, ["Alpha", "Beta", "Gamma"]);
  const original = await readSaves();
  const app = page.locator("#app");
  await page.locator("#selected-city").click();
  await expect(app).toHaveAttribute("data-started-seed", "42");
  await page.locator("#world-loading-enter").dispatchEvent("click");
  await expect(app).toHaveAttribute("data-world-status", "menu");
  await page.locator("#next-city").click();
  await expect(app).toHaveAttribute("data-started-seed", "43");
  await page.locator("#next-city").click();
  await expect(app).toHaveAttribute("data-started-seed", "44");
  const enter = page.locator("#world-loading-enter");
  await expect(enter).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() =>
    window.dispatchEvent(new Event("release-stale-city-errors")),
  );
  await expect(page.locator("#world-loading-title")).toContainText("Gamma");
  await expect(enter).toBeVisible();
  await expect(app).toHaveAttribute("data-prepared-speed", "44:0");
  await expect(app).toHaveAttribute("data-world-status", "menu");
  expect(await readSaves()).toEqual(original);

  await enter.click();
  await expect(page.locator(".world-loading")).toBeHidden({ timeout: 30_000 });
  await expect(app).toHaveAttribute("data-world-status", "ready");
  await expect(app).toHaveAttribute("data-prepared-speed", "44:1");
  await expect
    .poll(async () => (await readSaves()).current)
    .toBe("layout-city-2");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#main-menu").click();
  await expect(page.locator("#new-game-menu")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".city-flight")).toHaveCount(0, {
    timeout: 30_000,
  });
  await expect(page.locator("#selected-city")).toHaveAccessibleName(
    "Continue to Gamma",
  );
  const after = await readSaves();
  expect(after.updatedAt.slice(0, 2)).toEqual(original.updatedAt.slice(0, 2));
  expect(after.updatedAt[2]).not.toBe(original.updatedAt[2]);
});

test("ten saves fall back to the latest compatible city without removing a damaged last city @ui", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await seedCities(
    page,
    Array.from({ length: 10 }, (_, i) => `City ${i}`),
  );
  const damaged = { version: 2, id: "layout-city-0" };
  const readDamaged = () =>
    page.evaluate(
      () =>
        new Promise<unknown>((resolve, reject) => {
          const open = indexedDB.open("vgdev-town", 2);
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const database = open.result;
            const transaction = database.transaction("world-slot");
            const result = transaction
              .objectStore("world-slot")
              .get("city:layout-city-0");
            transaction.onerror = () => reject(transaction.error);
            transaction.oncomplete = () => {
              database.close();
              resolve(result.result);
            };
          };
        }),
    );
  await page.evaluate(
    (damaged) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("vgdev-town", 2);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction("world-slot", "readwrite");
          const store = transaction.objectStore("world-slot");
          store.put(damaged, `city:${damaged.id}`);
          const recentCity = store.get("city:layout-city-7");
          recentCity.onsuccess = () =>
            store.put(
              { ...recentCity.result, updatedAt: "2026-12-24T00:00:00.000Z" },
              "city:layout-city-7",
            );
          const incompatible = store.get("city:layout-city-9");
          incompatible.onsuccess = () =>
            store.put(
              {
                ...incompatible.result,
                updatedAt: "2026-12-25T00:00:00.000Z",
                metadata: { generatorFingerprint: "unsupported" },
              },
              "city:layout-city-9",
            );
          transaction.onerror = () => reject(transaction.error);
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
        };
      }),
    damaged,
  );
  await page.reload();
  await expect(page.locator("#selected-city")).toHaveAccessibleName(
    "Continue to City 7",
    {
      timeout: 30_000,
    },
  );
  await expect(page.locator(".game-error")).toContainText(
    "damaged or incomplete",
  );
  await page.locator("#menu-options").click();
  await expect(page.locator(".new-game-menu__city")).toHaveCount(9);
  expect(await readDamaged()).toEqual(damaged);
});

test("city flights cover both scene swaps and restore the selected city and camera @ui @chunks", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 844, height: 390 });
  await seedCities(page, ["Alpha", "Beta"]);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const rowSelector = "#previous-city, #selected-city, #next-city";
  await page.evaluate((selector) => {
    const app = document.querySelector<HTMLElement>("#app");
    if (!app) throw new Error("Missing app");
    const worlds = new WeakSet<Worker>();
    const postMessage = Worker.prototype.postMessage;
    const terminate = Worker.prototype.terminate;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message?.t === "world.init") worlds.add(this);
      return postMessage.call(this, message, ...args);
    };
    let terminated = 0;
    Worker.prototype.terminate = function () {
      if (worlds.delete(this)) app.dataset.terminated = String(++terminated);
      terminate.call(this);
    };
    const swaps: {
      planets: number;
      phase: string | undefined;
      opacity: string;
      loadingHidden: boolean;
      row: DOMRect[];
    }[] = [];
    new MutationObserver(() => {
      const planets = app.querySelectorAll(".city-planet-menu").length;
      if (planets === (swaps.at(-1)?.planets ?? 1)) return;
      const cloud = document.querySelector<HTMLElement>(".city-flight");
      swaps.push({
        planets,
        phase: cloud?.dataset.phase,
        opacity: cloud ? getComputedStyle(cloud, "::before").opacity : "0",
        loadingHidden:
          app.querySelector(".world-loading")?.hasAttribute("hidden") === true,
        row: Array.from(document.querySelectorAll(selector), (el) =>
          el.getBoundingClientRect().toJSON(),
        ),
      });
      app.dataset.flightSwaps = JSON.stringify(swaps);
    }).observe(app, { childList: true });
  }, rowSelector);

  const app = page.locator("#app");
  const flight = page.locator(".city-flight");
  const sign = page.locator("#selected-city");
  const planet = page.locator(".city-planet-menu");
  const enter = page.locator("#world-loading-enter");
  const row = () =>
    page
      .locator(rowSelector)
      .evaluateAll((items) =>
        items.map((element) => element.getBoundingClientRect().toJSON()),
      );
  const readSave = () =>
    page.evaluate(
      () =>
        new Promise<{
          camera: { x: number; z: number; alpha: number; zoom: number };
          current: string;
        }>((resolve, reject) => {
          const open = indexedDB.open("vgdev-town", 2);
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const database = open.result;
            const transaction = database.transaction("world-slot");
            const store = transaction.objectStore("world-slot");
            const slot = store.get("city:layout-city-1");
            const current = store.get("current-city");
            transaction.onerror = () => reject(transaction.error);
            transaction.oncomplete = () => {
              database.close();
              resolve({ camera: slot.result.camera, current: current.result });
            };
          };
        }),
    );
  const returnToPlanet = async () => {
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#main-menu").click();
  };
  const assertReturned = async () => {
    await expect(app).toHaveAttribute("data-world-status", "menu");
    await expect(flight).toHaveCount(0);
    await expect(planet).toHaveCount(1);
    await expect(page.locator("#main-menu")).toHaveCount(0);
    await expect(sign).toHaveAttribute(
      "data-selected-city-id",
      "layout-city-1",
    );
    await expect(
      planet.locator(".city-planet-menu__marker[aria-pressed=true]"),
    ).toHaveCount(1);
    await expect(planet.locator(".city-planet-menu__marker")).toHaveCount(2);
    expect(await row()).toEqual(initialRow);
  };

  await page.locator("#next-city").click();
  const initialRow = await row();
  await expect(enter).toBeVisible({ timeout: 60_000 });
  await enter.click();
  await expect(flight).toHaveAttribute("data-phase", "departure");
  expect(await row()).toEqual(initialRow);
  await expect(flight).toHaveAttribute("data-phase", "arrival");
  await page.screenshot({ path: testInfo.outputPath("city-descent.png") });
  await expect(app).toHaveAttribute("data-world-status", "ready");
  await expect(planet).toHaveCount(0);
  await expect(page.locator("#main-menu")).toHaveCount(1);

  await page.mouse.move(400, 220);
  await page.mouse.wheel(0, -180);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(450, 220);
  await page.mouse.up({ button: "middle" });
  await page.mouse.down();
  await page.mouse.move(415, 230);
  await page.mouse.up();
  await returnToPlanet();
  await assertReturned();
  const saved = await readSave();
  expect(saved.current).toBe("layout-city-1");
  expect(saved.camera.zoom).toBeGreaterThan(1);
  expect(saved.camera.alpha).not.toBeCloseTo(-Math.PI / 4);
  expect(Math.hypot(saved.camera.x, saved.camera.z)).toBeGreaterThan(0);
  await expect(app).toHaveAttribute("data-terminated", "1");
  await page.screenshot({ path: testInfo.outputPath("planet-return.png") });

  await sign.click();
  await expect(enter).toBeVisible({ timeout: 60_000 });
  await enter.click();
  await expect(flight).toHaveAttribute("data-phase", "departure");
  await page.mouse.dblclick(400, 220);
  await expect(app).toHaveAttribute("data-world-status", "ready");
  await expect(page.locator("#main-menu")).toHaveCount(1);
  await returnToPlanet();
  await expect(flight).toHaveAttribute("data-phase", "departure");
  await page.keyboard.press("Escape");
  await assertReturned();
  await expect(app).toHaveAttribute("data-terminated", "2");
  expect(await readSave()).toEqual(saved);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => {
    const monitor = new MutationObserver(() => {
      const layer = document.querySelector(".city-flight");
      if (!layer) return;
      const opacity = Number(getComputedStyle(layer, "::before").opacity);
      if (opacity > 0 && opacity < 1)
        document.body.dataset.partialCloud = "true";
    });
    monitor.observe(document.body, {
      subtree: true,
      attributeFilter: ["style"],
    });
  });
  await sign.click();
  await expect(enter).toBeVisible({ timeout: 60_000 });
  await enter.click();
  await expect(app).toHaveAttribute("data-world-status", "ready");
  await returnToPlanet();
  await assertReturned();
  await expect(app).toHaveAttribute("data-terminated", "3");
  expect(
    await page.locator("body").getAttribute("data-partial-cloud"),
  ).toBeNull();

  const swaps = JSON.parse(
    (await app.getAttribute("data-flight-swaps")) ?? "[]",
  );
  expect(swaps).toEqual(
    [0, 1, 0, 1, 0, 1].map((planets) => ({
      planets,
      phase: "covered",
      opacity: "1",
      loadingHidden: planets === 1,
      row: initialRow,
    })),
  );
  expect(errors).toEqual([]);
});

test("the city sign keeps its geometry while 31 localized names are measured @ui", async ({
  page,
}) => {
  await seedCities(page, ["Київ", "New York"]);
  const viewports = [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
    { width: 320, height: 568 },
    { width: 568, height: 320 },
    { width: 412, height: 915 },
    { width: 915, height: 412 },
    { width: 1366, height: 768 },
  ];

  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    const geometry = await page.evaluate(() => {
      const selectors = [
        "#menu-options",
        "#menu-music",
        "#previous-city",
        "#selected-city",
        "#next-city",
      ];
      return selectors.map((selector) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (!element) throw new Error(`Missing menu control: ${selector}`);
        const rect = element.getBoundingClientRect();
        return {
          selector,
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          right: rect.right,
          bottom: rect.bottom,
          visible: getComputedStyle(element).visibility === "visible",
        };
      });
    });
    for (const control of geometry) {
      expect(control.visible, control.selector).toBe(true);
      expect(control.width, control.selector).toBeGreaterThanOrEqual(44);
      expect(control.height, control.selector).toBeGreaterThanOrEqual(44);
      expect(control.x, control.selector).toBeGreaterThanOrEqual(0);
      expect(control.y, control.selector).toBeGreaterThanOrEqual(0);
      expect(control.right, control.selector).toBeLessThanOrEqual(
        viewport.width,
      );
      expect(control.bottom, control.selector).toBeLessThanOrEqual(
        viewport.height,
      );
    }
    const center = geometry.find((item) => item.selector === "#selected-city");
    if (!center) throw new Error("Missing selected city sign.");
    expect(
      Math.abs(center.x + center.width / 2 - viewport.width / 2),
    ).toBeLessThan(1);
  }

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    const measurement = await page
      .locator(".new-game-menu__city-name-viewport")
      .evaluate((element, names) => {
        const track = element.querySelector(".new-game-menu__city-name");
        if (!track) throw new Error("Missing city name track.");
        const sample = document.createElement("span");
        sample.className = track.className;
        sample.style.position = "absolute";
        element.append(sample);
        try {
          return names.filter((name) => {
            sample.textContent = name;
            return sample.scrollWidth > element.clientWidth;
          });
        } finally {
          sample.remove();
        }
      }, cityNames);
    expect(measurement.length, measurement.join(", ")).toBeLessThanOrEqual(
      Math.floor(cityNames.length * 0.1),
    );
  }
});
