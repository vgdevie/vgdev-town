// @vitest-environment happy-dom
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { afterEach, expect, it, vi } from "vitest";
import { GAME_CONSTANTS, type DemolishResultMessage } from "@vgdev/shared";
import { createDemolitionTool } from "./demolition-tool";

const originalLanguage = navigator.language;

afterEach(() => {
  Object.defineProperty(navigator, "language", {
    configurable: true,
    value: originalLanguage,
  });
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("demolishes the inclusive rectangle selected by two taps", async () => {
  Object.defineProperty(navigator, "language", {
    configurable: true,
    value: "ru-RU",
  });
  const container = document.createElement("div");
  const canvas = document.createElement("canvas");
  container.append(canvas);
  document.body.append(container);
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    right: 100,
    bottom: 100,
    width: 100,
    height: 100,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  Object.assign(canvas, {
    setPointerCapture: vi.fn(),
    hasPointerCapture: vi.fn(() => true),
    releasePointerCapture: vi.fn(),
  });

  const meters = GAME_CONSTANTS.grid.metersPerTile;
  const scene = {
    activeCamera: {
      viewport: {
        toGlobal: () => ({ x: 0, y: 0, width: 100, height: 100 }),
      },
    },
    getEngine: () => ({
      getRenderWidth: () => 100,
      getRenderHeight: () => 100,
    }),
    getTransformMatrix: () => Matrix.Scaling(0.01, 0.01, 0.01),
    onBeforeRenderObservable: {
      add: vi.fn(() => ({})),
      remove: vi.fn(),
    },
    pick: (x: number, z: number) => ({
      hit: true,
      pickedPoint: new Vector3(x, 0, z),
    }),
  } as unknown as Scene;
  const demolish = vi.fn(async (): Promise<DemolishResultMessage> => ({
    t: "demolish.result",
    worldId: 0,
    removed: {
      roadPieces: 0,
      buildings: 0,
      props: 0,
      markers: 0,
      edgeOverrides: 0,
    },
  }));
  const onNotice = vi.fn();
  const tool = createDemolitionTool(
    container,
    canvas,
    scene,
    {
      isGround: () => true,
      tileOutline: (x, z) => [
        new Vector3(x * meters, 0, z * meters),
        new Vector3((x + 1) * meters, 0, z * meters),
        new Vector3((x + 1) * meters, 0, (z + 1) * meters),
        new Vector3(x * meters, 0, (z + 1) * meters),
        new Vector3(x * meters, 0, z * meters),
      ],
    },
    { minX: 0, minZ: 0, maxX: 15, maxZ: 15 },
    () => [0, 0],
    demolish,
    vi.fn(),
    onNotice,
  );
  tool.setActive(true);

  const tap = (x: number, z: number) => {
    for (const type of ["pointerdown", "pointerup"]) {
      const event = new Event(type);
      Object.defineProperties(event, {
        pointerId: { value: 1 },
        button: { value: 0 },
        clientX: { value: x },
        clientY: { value: z },
      });
      canvas.dispatchEvent(event);
    }
  };
  tap(25, 15);
  expect(
    container.querySelector<HTMLElement>(".demolish-marker")?.hidden,
  ).toBe(false);
  expect(onNotice).toHaveBeenLastCalledWith("Выберите противоположный угол.");
  tap(5, 35);
  await vi.waitFor(() =>
    expect(demolish).toHaveBeenCalledWith({
      t: "demolish.area",
      min: [0, 1],
      max: [2, 3],
    }),
  );
  expect(
    container.querySelector<HTMLElement>(".demolish-marker")?.hidden,
  ).toBe(true);
  expect(onNotice).toHaveBeenLastCalledWith("Снесено: 9 тайлов.");
  tool.dispose();
});
