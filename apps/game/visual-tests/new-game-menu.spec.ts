import { expect, test, type Page } from "@playwright/test";
import type { LoadPhaseEvent, WorkerToMainMessage } from "@vgdev/shared";
import { GAME_CONSTANTS } from "../../../packages/shared/constants";
import { MENU_PLANET } from "../../../packages/shared/src/menu-planet";
import { enableDeveloperTools, enterPreparedCity } from "./render-helpers";

async function storeLegacyAutosave(page: Page, preset: "plain" | "islands") {
  await page.evaluate(
    (savedPreset) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("vgdev-town", 2);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction("world-slot", "readwrite");
          const store = transaction.objectStore("world-slot");
          const metadata = {
            generatorFingerprint: "vgdev-town-generator-b14-2026-11-28",
            worldJson: {
              version: 1,
              type: "finite",
              bounds: { min_x: -64, min_z: -64, max_x: 63, max_z: 63 },
              sea_level: 0,
              source: {
                kind: "generated",
                seed: "42",
                preset: savedPreset,
              },
            },
            chunks: [],
          };
          store.put({ version: 1, metadata }, "autosave");
          store.put(
            {
              version: 2,
              id: "legacy-autosave",
              name: "City 1",
              createdAt: "2026-12-23T00:00:00.000Z",
              updatedAt: "2026-12-23T00:00:00.000Z",
              metadata,
            },
            "city:legacy-autosave",
          );
          store.put("legacy-autosave", "current-city");
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      }),
    preset,
  );
}

async function enterSelectedCity(page: Page): Promise<void> {
  const sign = page.locator("#selected-city");
  await expect(sign).toHaveAttribute("data-state", /^(load|enter)$/, {
    timeout: 30_000,
  });
  if ((await sign.getAttribute("data-state")) === "load") await sign.click();
  await enterPreparedCity(page);
}

async function openNewMap(page: Page): Promise<void> {
  await page.locator('#selected-city[data-state="create"]').click();
}

async function openSettings(page: Page): Promise<void> {
  const settings = page.locator("#settings-menu");
  if (!(await settings.isVisible()))
    await page.locator("#menu-options").click();
  await expect(settings).toBeVisible();
}

async function openSettingsGroup(page: Page, name: string): Promise<void> {
  await page
    .locator(".graphics-panel__group summary", { hasText: name })
    .click();
}

test("new game menu renders and validates seed @ui", async ({ page }) => {
  await enableDeveloperTools(page);
  await page.goto("/");

  const menu = page.locator("#new-game-menu");
  await expect(menu).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#selected-city")).toHaveAttribute(
    "data-state",
    "create",
  );
  await openSettings(page);
  await expect(page.locator(".graphics-panel")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await openNewMap(page);
  await expect(page.locator("#seed-input")).toHaveValue(/^\d+$/);
  await expect(page.locator("#map-size")).toBeVisible();
  await page.locator(".new-game-menu__developer-tools summary").click();
  await expect(page.locator("#traffic-bench")).toBeVisible();
  await expect(page.locator("#traffic-bench-vehicles")).toBeDisabled();
  await expect(page.locator("#traffic-bench-vehicles option")).toHaveCount(4);
  await page.locator("#traffic-bench").check();
  await expect(page.locator("#traffic-bench-vehicles")).toBeEnabled();
  await page.locator("#traffic-bench-vehicles").selectOption("5000");
  await expect(page.locator('input[name="preset"]')).toHaveCount(3);
  await expect(
    page.locator('input[name="preset"][value="mountains"]'),
  ).toHaveCount(0);
  await expect(
    page.locator('input[name="preset"][value="islands"]'),
  ).toHaveCount(0);

  await page.locator("#seed-input").fill("-1");
  await page.locator("#create-world").click();
  await expect(page.locator("#seed-error")).toBeVisible();

  await page.screenshot({
    path: "test-results/new-game-menu.png",
    fullPage: true,
  });
});

for (const [size, seed, target] of [
  ["128", "42", "2000"],
  ["256", "18446744073709551615", "10000"],
  ["256", "42", "20000"],
]) {
  test(`creates the ${size}/${target} traffic benchmark with recording available @ui @traffic`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      const observed = new WeakSet<Worker>();
      const phases: LoadPhaseEvent[] = [];
      const order: string[] = [];
      const markerSnapshots: number[] = [];
      const initialChunkPriorities: number[] = [];
      Object.assign(window, {
        benchLoadEvents: {
          phases,
          order,
          markerSnapshots,
          initialChunkPriorities,
        },
      });
      let builds = 0;
      let maxTreeBytes = 0;
      Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
        apply(post, worker, args) {
          const command = args[0]?.command;
          if (
            args[0]?.t === "world.init" &&
            args[0].profileTrafficLoad &&
            !observed.has(worker)
          ) {
            observed.add(worker);
            worker.addEventListener(
              "message",
              ({ data }: MessageEvent<WorkerToMainMessage>) => {
                if (data.t === "debug.markers.data") {
                  markerSnapshots.push(data.tripMarkers.length);
                }
                if (data.t === "worker.event") {
                  if (data.kind === "load_phase") {
                    phases.push(data);
                    order.push(data.phase);
                  }
                  if (data.kind === "rebuild_transit") order.push(data.kind);
                }
                if (data.t !== "vehicles.frame") return;
                if (!order.includes(data.t)) {
                  order.push(data.t);
                  document.documentElement.dataset.testFirstTrafficLostSeconds =
                    String(data.stats?.lostSeconds);
                }
                if (!data.stats) return;
                if (data.count > 0) {
                  document.documentElement.dataset.testTrafficHasVehicles =
                    "true";
                }
                builds += data.stats.routing.treeBuilds;
                maxTreeBytes = Math.max(
                  maxTreeBytes,
                  data.stats.routing.treeBytes,
                );
                document.documentElement.dataset.testTrafficRouteTrees = `${data.stats.routing.trees},${builds},${maxTreeBytes}`;
              },
            );
          }
          if (
            observed.has(worker) &&
            command?.t === "chunks.want" &&
            !order.includes("vehicles.frame")
          ) {
            for (const [, , priority] of command.list) {
              initialChunkPriorities.push(priority);
            }
          }
          if (observed.has(worker) && command?.t === "vehicles.request") {
            document.documentElement.dataset.testTrafficRequested = "true";
            if (document.querySelector(".world-loading:not([hidden])")) {
              document.documentElement.dataset.testTrafficDuringLoading =
                "true";
            }
          }
          return Reflect.apply(post, worker, args);
        },
      });
    });
    await enableDeveloperTools(page);
    await page.goto("/");
    await openNewMap(page);
    await page.locator("#map-size").selectOption(size);
    await page.locator("#seed-input").fill(seed);
    await page.locator(".new-game-menu__developer-tools summary").click();
    await page.locator("#traffic-bench").check();
    await page.locator("#traffic-bench-vehicles").selectOption(target);
    await page.locator("#create-world").click();

    const app = page.locator("#app");
    const record = page.getByRole("button", {
      name: "Start performance recording",
    });
    const startupError = page
      .getByRole("alert")
      .filter({ hasText: "Game could not start" });
    await expect(record.or(startupError)).toBeVisible({ timeout: 90_000 });
    await expect(startupError).toHaveCount(0);
    await expect(app).toHaveAttribute("data-world-status", "ready");
    await expect(app).toHaveAttribute(
      "data-traffic-bench-hash",
      /^[0-9a-f]{8}$/,
    );
    await expect(page.locator(".world-loading")).toBeHidden({
      timeout: 90_000,
    });
    const root = page.locator("html");
    await expect(root).toHaveAttribute("data-test-traffic-requested", "true");
    await expect(root).toHaveAttribute(
      "data-test-first-traffic-lost-seconds",
      "0",
    );
    await expect(root).not.toHaveAttribute(
      "data-test-traffic-during-loading",
      "true",
    );
    await record.click();
    const routeTrees = async () =>
      ((await root.getAttribute("data-test-traffic-route-trees")) ?? "0,0,0")
        .split(",")
        .map(Number);
    await expect
      .poll(async () => (await routeTrees())[1], {
        timeout: 45_000,
      })
      .toBeGreaterThan(0);
    if (size === "256" && target === "20000") {
      await expect(root).toHaveAttribute(
        "data-test-traffic-has-vehicles",
        "true",
        {
          timeout: 45_000,
        },
      );
    }
    const [trees, , treeBytes] = await routeTrees();
    expect(trees).toBeGreaterThan(0);
    expect(trees).toBeLessThan(GAME_CONSTANTS.traffic.routeTrees);
    expect(treeBytes).toBeLessThanOrEqual(
      GAME_CONSTANTS.traffic.routeTreeBudgetBytes,
    );
    test.info().annotations.push({
      type: "route-trees",
      description: `${trees} trees, ${treeBytes} bytes`,
    });
    await page
      .getByRole("button", { name: "Stop performance recording" })
      .click();
    const csv = await page.locator(".perf-log__text").inputValue();
    expect(csv).toContain(
      `# route_tree_budget_bytes=${GAME_CONSTANTS.traffic.routeTreeBudgetBytes}\n`,
    );
    expect(csv).toContain(`# traffic_bench_target_vehicles=${target}\n`);
    expect(csv).toContain(
      `# traffic_bench_hash=${await app.getAttribute("data-traffic-bench-hash")}\n`,
    );
    const events = await page.evaluate(
      () =>
        (
          window as Window & {
            benchLoadEvents: {
              phases: LoadPhaseEvent[];
              order: string[];
              markerSnapshots: number[];
              initialChunkPriorities: number[];
            };
          }
        ).benchLoadEvents,
    );
    expect(
      events.order.filter((entry) => entry === "rebuild_transit"),
    ).toHaveLength(1);
    // The network is built while the first chunks mesh, before they are reported ready.
    expect(events.order.indexOf("rebuild_transit")).toBeLessThan(
      events.order.indexOf("initial_chunk_mesh_apply"),
    );
    const benchReport = await app.getAttribute("data-traffic-bench-report");
    if (!benchReport) throw new Error("Missing traffic benchmark report.");
    const report = JSON.parse(benchReport) as {
      markers: number;
      residents: number;
      expectedVehicles: number;
      estimatedTripDurationSeconds: number;
    };
    expect(events.markerSnapshots).toEqual([0, report.markers]);
    if (size === "256" && target === "20000") {
      expect(report.markers).toBe(GAME_CONSTANTS.worldFormat.maxTripMarkers);
    }
    expect(csv).toContain(`# traffic_bench_residents=${report.residents}\n`);
    expect(csv).toContain(`# traffic_bench_markers=${report.markers}\n`);
    expect(csv).toContain(
      `# traffic_bench_expected_vehicles=${report.expectedVehicles}\n`,
    );
    expect(csv).toContain(
      `# traffic_bench_estimated_trip_duration_seconds=${report.estimatedTripDurationSeconds}\n`,
    );
    expect(events.initialChunkPriorities).toContain(
      GAME_CONSTANTS.streaming.chunkPriorityVisible,
    );
    expect(events.initialChunkPriorities).not.toContain(
      GAME_CONSTANTS.streaming.chunkPriorityPreload,
    );
    expect(events.order.slice(-2)).toEqual([
      "first_vehicle_frame",
      "vehicles.frame",
    ]);
    const loadLine = csv
      .split("\n")
      .find((line) => line.startsWith("# load_phases="));
    if (!loadLine) throw new Error("Missing load_phases CSV metadata.");
    const load = JSON.parse(loadLine.slice("# load_phases=".length)) as {
      totalMs: number;
      stagesMs: Record<string, number>;
      workMs: Record<string, number>;
    };
    expect(load.workMs).toEqual(
      Object.fromEntries(
        events.phases.map(({ phase, durationMs }) => [phase, durationMs]),
      ),
    );
    expect(load.workMs.route_landmarks).toBe(0);
    expect(Object.keys(load.workMs)).toEqual(
      expect.arrayContaining([
        "world_create",
        "command:road.build",
        "command:template.place",
        "command:debug.marker.place",
        "lane_graph",
        "road_graph",
        "transit_setup",
        "initial_chunk_generation",
        "initial_chunk_mesh_apply",
        "first_vehicle_frame",
        "route_landmarks",
      ]),
    );
    expect(
      Object.values(load.workMs).every((ms) => Number.isFinite(ms) && ms >= 0),
    ).toBe(true);
    expect(load.totalMs).toBeGreaterThan(0);
    expect(
      Object.values(load.stagesMs).reduce((sum, ms) => sum + ms, 0),
    ).toBeCloseTo(load.totalMs);
  });
}

test("natural color correction is optional and persists across reloads @ui", async ({
  page,
}) => {
  await page.goto("/");
  await openSettings(page);
  const correction = page.getByLabel("Natural color correction");
  await expect(correction).toBeChecked();
  await correction.uncheck();
  await expect(page.getByText("Some changes apply after reload.")).toBeHidden();

  await page.reload();
  await openSettings(page);
  await expect(correction).not.toBeChecked();
  await correction.check();
  await page.reload();
  await openSettings(page);
  await expect(correction).toBeChecked();
});

test("performance recording includes streaming and frame diagnostics @ui", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await enableDeveloperTools(page);
  await page.goto("/");
  await openNewMap(page);
  await page.locator("#map-size").selectOption("128");
  await page.locator("#seed-input").fill("42");
  await page.locator('input[name="preset"][value="plain"]').check();
  await page.locator("#create-world").click();
  await enterPreparedCity(page);
  const record = page.getByRole("button", {
    name: "Start performance recording",
  });
  await expect(record).toBeVisible({ timeout: 90_000 });
  await record.click();
  await page.waitForTimeout(1500);
  await page
    .getByRole("button", { name: "Stop performance recording" })
    .click();
  const csv = await page.locator(".perf-log__text").inputValue();
  const header = csv.split("\n").find((line) => line.startsWith("t_s,"));
  expect(header).toBeDefined();
  for (const column of [
    "between_frames_ms_avg",
    "stream_ms_max",
    "shadow_update_ms_max",
    "chunks_loading",
    "chunks_visible",
    "chunks_render_wanted",
    "mesh_pending",
    "mesh_completed",
    "mesh_worker_ms_sum",
    "mesh_apply_ms_max",
    "chunk_handle_ms_max",
    "graphics_current",
  ])
    expect(header?.split(",")).toContain(column);
  const rows = csv.split("\n").filter((line) => /^\d/.test(line));
  expect(rows.length).toBeGreaterThan(0);
  const columns = header!.split(",");
  const row = rows[0].split(",");
  for (const column of [
    "between_frames_ms_avg",
    "stream_ms_max",
    "chunks_resident",
    "mesh_pending",
    "mesh_apply_ms_max",
  ]) {
    const value = row[columns.indexOf(column)];
    expect(value).not.toBe("");
    expect(Number.isFinite(Number(value))).toBe(true);
  }
});

test("LOD thresholds are independent and persist without reload @ui", async ({
  page,
}) => {
  await page.goto("/");
  await openSettings(page);
  await openSettingsGroup(page, "Detail");
  for (const [label, value] of [
    ["Decoration LOD (view height, m)", "40"],
    ["Vehicle LOD (view height, m)", "120"],
    ["Building LOD (view height, m)", "300"],
  ] as const) {
    const slider = page.getByLabel(label);
    await slider.fill(value);
    await slider.dispatchEvent("change");
    await expect(slider).toHaveValue(value);
  }
  await expect(page.getByText("Some changes apply after reload.")).toBeHidden();
  await page.reload();
  await openSettings(page);
  await expect(page.getByLabel("Decoration LOD (view height, m)")).toHaveValue(
    "40",
  );
  await expect(page.getByLabel("Vehicle LOD (view height, m)")).toHaveValue(
    "120",
  );
  await expect(page.getByLabel("Building LOD (view height, m)")).toHaveValue(
    "300",
  );
});

test("trip intensity persists without requiring a reload @ui @traffic", async ({
  page,
}) => {
  await page.goto("/");
  await openSettings(page);
  await openSettingsGroup(page, "Traffic");
  const intensity = page.getByLabel("Trip intensity");
  await expect(intensity).toHaveAttribute("min", "0");
  await expect(intensity).toHaveAttribute("max", "5");
  await intensity.fill("2.5");
  await intensity.dispatchEvent("change");
  await expect(page.getByText("Some changes apply after reload.")).toBeHidden();
  await page.reload();
  await openSettings(page);
  await openSettingsGroup(page, "Traffic");
  await expect(intensity).toHaveValue("2.5");
  await intensity.fill("0");
  await intensity.dispatchEvent("change");
  await page.reload();
  await openSettings(page);
  await expect(intensity).toHaveValue("0");
});

test("the disabled islands preset cannot start a new world @ui", async ({
  page,
}) => {
  await page.goto("/?map=128&preset=islands&seed=42");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-world-status",
    "error",
  );
  await expect(page.getByRole("alert")).toContainText(
    "Preset is not available for new worlds: islands",
  );
});

test("an existing islands save still opens @ui", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await expect(page.locator("#new-game-menu")).toBeVisible();
  await storeLegacyAutosave(page, "islands");
  await page.reload();
  await expect(page.locator("#new-game-menu")).toBeVisible();
  await enterSelectedCity(page);
  await expect(page.locator("#app")).toHaveAttribute(
    "data-world-status",
    "ready",
    { timeout: 90_000 },
  );
});

test("an older highway autosave is preserved and not loaded @ui", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("#new-game-menu")).toBeVisible();
  await storeLegacyAutosave(page, "plain");
  await page.reload();
  await expect(page.locator("#new-game-menu")).toBeVisible();
  await expect(page.locator("#selected-city")).toHaveAttribute(
    "data-state",
    "create",
  );
  await expect(page.locator(".game-error")).toContainText(
    "Autosave uses a different generator fingerprint. It was not loaded.",
  );
  const saved = await page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const request = indexedDB.open("vgdev-town", 2);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const get = database
            .transaction("world-slot", "readonly")
            .objectStore("world-slot")
            .get("autosave");
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            database.close();
            resolve(get.result.metadata.generatorFingerprint);
          };
        };
      }),
  );
  expect(saved).toBe("vgdev-town-generator-b14-2026-11-28");
});

test("a new highway autosave reloads with its saved chunks @ui", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message?.t === "world.init") {
        Object.assign(window, {
          restoredHighwayChunks: message.source.savedChunks?.length ?? 0,
        });
      }
      return original.call(this, message, ...args);
    };
  });
  await page.goto("/");
  await openNewMap(page);
  await page.locator("#seed-input").fill("42");
  await page.locator('input[name="preset"][value="plain"]').check();
  await page.locator("#create-world").click();
  await enterPreparedCity(page);
  await expect(page.locator("#app")).toHaveAttribute(
    "data-world-status",
    "ready",
    { timeout: 90_000 },
  );
  await page.locator("#main-menu").click();
  await page.locator(".pause-menu__main-menu").click();
  await expect(page.locator("#selected-city")).toHaveAttribute(
    "data-state",
    /^(load|enter)$/,
    { timeout: 30_000 },
  );
  await page.reload();
  await expect(page.locator("#new-game-menu")).toBeVisible();
  await enterSelectedCity(page);
  await expect(page.locator("#app")).toHaveAttribute(
    "data-world-status",
    "ready",
    { timeout: 90_000 },
  );
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { restoredHighwayChunks: number })
          .restoredHighwayChunks,
    ),
  ).toBeGreaterThan(0);
});

test("world loading progress advances before the first ready frame @ui", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 360, height: 720 });
  await page.addInitScript(() => {
    const original = Worker.prototype.postMessage;
    const pending = new Set(["world.init", "build"]);
    for (const type of pending) {
      window.addEventListener(`release:${type}`, () => pending.delete(type), {
        once: true,
      });
    }
    Worker.prototype.postMessage = function (message, ...args) {
      if (pending.has(message?.t)) {
        window.addEventListener(
          `release:${message.t}`,
          () => original.call(this, message, ...args),
          { once: true },
        );
        return;
      }
      return original.call(this, message, ...args);
    };
  });
  await enableDeveloperTools(page);
  await page.goto("/");
  await openNewMap(page);
  const name = page.locator("#city-name-input");
  await expect(name).not.toHaveValue("");
  await expect(name).not.toHaveValue("New city");
  const firstName = await name.inputValue();
  await expect
    .poll(async () => {
      await page.locator("#regenerate-city-name").click();
      return name.inputValue();
    })
    .not.toBe(firstName);
  const cityName = await name.inputValue();
  await page.locator('input[name="preset"][value="plain"]').check();
  await page.locator("#create-world").click();

  const sign = page.locator("#selected-city");
  const point = page.locator(
    '.city-planet-menu__pin[data-city-id="new-city-site"]',
  );
  await expect(page.locator(".world-loading")).toBeHidden();
  await expect(sign).toHaveAttribute("data-state", "loading");
  await expect(sign).toHaveText(/^Loading \d+%$/);
  await expect(sign).toBeDisabled();
  await expect(point).toHaveAttribute("data-state", "loading");
  await expect(point.locator(".city-planet-menu__ring")).toBeVisible();
  const percent = async () =>
    Number((await sign.textContent())?.match(/(\d+)%/)?.[1] ?? -1);
  // Even a blocked world.init must show movement without claiming completion.
  const { metadata, estimatedHeadroom } = MENU_PLANET.loadProgress;
  await expect.poll(percent, { timeout: 30_000 }).toBeGreaterThan(metadata / 2);
  expect(await percent()).toBeLessThanOrEqual(metadata / 2 + estimatedHeadroom);
  await expect(point).toHaveAttribute("style", /--load-percent:\s*[1-9]\d?\b/);

  await page.evaluate(() =>
    window.dispatchEvent(new Event("release:world.init")),
  );
  await expect.poll(percent, { timeout: 60_000 }).toBeGreaterThan(metadata);
  expect(await percent()).toBeLessThan(100);
  await expect(sign).toHaveAttribute("data-state", "loading");

  await page.evaluate(() => window.dispatchEvent(new Event("release:build")));
  await expect(sign).toHaveAttribute("data-state", "enter", {
    timeout: 60_000,
  });
  await expect(sign).toHaveText("Enter city");
  await expect(point).toHaveAttribute("data-state", "ready");
  await expect(point.locator(".city-planet-menu__name")).toHaveText(cityName);
  await expect(page.locator(".city-planet-menu__enter")).toHaveCount(0);
  for (const hud of [".debug-overlay", ".mini-map", "#main-menu"]) {
    await expect(page.locator(hud)).toBeHidden();
  }
  await sign.click();
  await expect(page.locator("#app")).toHaveAttribute(
    "data-world-status",
    "ready",
    {
      timeout: 30_000,
    },
  );
  await page
    .getByRole("button", { name: "Start performance recording" })
    .click();
  await page
    .getByRole("button", { name: "Stop performance recording" })
    .click();
  const csv = await page.locator(".perf-log__text").inputValue();
  const summary = csv.match(/^# load_phases=(.+)$/m)?.[1];
  if (!summary) throw new Error("Missing menu load phases in Rec.");
  const phases = JSON.parse(summary);
  expect(phases.stagesMs.world).toEqual(expect.any(Number));
  expect(phases.workMs.world_source).toEqual(expect.any(Number));
  expect(phases.workMs.world_regional_highways).toEqual(expect.any(Number));
  expect(phases.initial.meshes).toBeGreaterThan(0);
  expect(phases.initial.firstMeshStartMs).toBeGreaterThanOrEqual(
    phases.initial.firstDataMs,
  );
  expect(
    phases.initial.visibleMeshesMs + phases.initial.sceneWaitMs,
  ).toBeCloseTo(phases.stagesMs.initialChunks);
  expect(phases.workMs.initial_chunk_texture).toEqual(expect.any(Number));
  expect(phases.workMs.initial_chunk_mesh_apply).toEqual(expect.any(Number));
});

test("startup WASM failure returns to the menu with an error @ui", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const OriginalWorker = Worker;
    window.Worker = new Proxy(OriginalWorker, {
      construct(target, args: ConstructorParameters<typeof Worker>) {
        if (args[1]?.name === "sim-worker") {
          const script = new Blob(
            [
              'postMessage({t:"error",code:"WASM_PANIC",message:"startup failure"}); close();',
            ],
            { type: "text/javascript" },
          );
          return new OriginalWorker(URL.createObjectURL(script));
        }
        return Reflect.construct(target, args);
      },
    });
  });
  await page.goto("/");
  await openNewMap(page);
  await page.locator("#create-world").click();
  await expect(page.locator("#new-game-menu")).toBeVisible();
  await expect(page.locator(".world-loading")).toContainText(
    "WASM_PANIC: startup failure",
  );
  await expect(
    page.getByRole("button", { name: "Create a new city" }),
  ).toBeVisible();
});

test("phone menu fits the viewport and prevents pinch zoom @ui", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto("/");
  const menu = page.locator("#new-game-menu");
  await expect(menu).toBeVisible();
  await openNewMap(page);
  const panel = page.locator(".new-game-menu__panel");
  const rect = await panel.boundingBox();
  expect(rect).not.toBeNull();
  expect(rect!.x).toBeGreaterThanOrEqual(0);
  expect(rect!.x + rect!.width).toBeLessThanOrEqual(360);
  await expect(page.locator("#map-size option")).toHaveText([
    "128×128",
    "256×256",
    "512×512",
    "1024×1024",
  ]);
  expect(
    await menu.evaluate((element) => {
      const event = new TouchEvent("touchmove", {
        cancelable: true,
        touches: [
          new Touch({ identifier: 1, target: element }),
          new Touch({ identifier: 2, target: element }),
        ],
      });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  ).toBe(true);
});

for (const size of [256, 512]) {
  test(`creates a ${size} map and navigates using the mini-map @ui`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      const original = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...args) {
        if (message?.t === "world.init") {
          Object.assign(window, { recordedWorldInit: message });
        }
        return original.call(this, message, ...args);
      };
    });
    await page.goto("/");
    await openNewMap(page);
    await page.locator("#map-size").selectOption(String(size));
    await page.locator("#seed-input").fill("42");
    await page.locator('input[name="preset"][value="plain"]').check();
    await page.locator("#create-world").click();
    await enterPreparedCity(page);
    const init = await page.evaluate(
      () =>
        (window as unknown as { recordedWorldInit: unknown }).recordedWorldInit,
    );
    expect(init).toMatchObject({
      bounds: {
        minX: -size / 2,
        minZ: -size / 2,
        maxX: size / 2 - 1,
        maxZ: size / 2 - 1,
      },
      source: { seed: "42", preset: "plain" },
    });
    await page.locator(".mini-map__toggle").click();
    const marker = page.locator(".mini-map__camera");
    const before = await marker.getAttribute("style");
    await page
      .locator(".mini-map__viewport")
      .click({ position: { x: 10, y: 10 } });
    await expect.poll(() => marker.getAttribute("style")).not.toBe(before);
    const afterClick = await marker.getAttribute("style");
    await page.locator(".mini-map__viewport").press("ArrowRight");
    await expect.poll(() => marker.getAttribute("style")).not.toBe(afterClick);
  });
}

test("autosaved city can be reopened from its slot after returning to menu @ui", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await enableDeveloperTools(page);
  await page.goto("/");
  await openNewMap(page);
  await page.locator("#seed-input").fill("42");
  await page.locator('input[name="preset"][value="plain"]').check();
  await page.locator("#create-world").click();
  await enterPreparedCity(page);
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  const tools = page.getByRole("dialog", { name: "Tools" });
  await tools.getByRole("button", { name: "Nature", exact: true }).click();
  await tools.getByRole("button", { name: "Terrain", exact: true }).click();
  await tools.getByRole("button", { name: "Raise", exact: true }).click();
  await page.locator(".game-canvas").click({ position: { x: 400, y: 300 } });
  await page.locator(".traffic-debug__toggle").click();
  await page.getByRole("tab", { name: "Markers" }).click();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await page.locator(".game-canvas").click({ position: { x: 450, y: 300 } });
  await page.locator("#main-menu").click();
  await page.locator(".pause-menu__main-menu").click();
  await enterSelectedCity(page);
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Tool path" })).toHaveText(
    "Tools",
  );
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page.reload();
  await expect(page.locator("#new-game-menu")).toBeVisible();
  await enterSelectedCity(page);
  await expect(page.locator("#app")).toHaveAttribute(
    "data-world-status",
    "ready",
    { timeout: 90_000 },
  );
  await expect(page.locator("#new-game-menu")).toBeHidden();
  await expect(page.locator("#main-menu")).toBeVisible();
});
