// @vitest-environment happy-dom
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PickingInfo } from "@babylonjs/core/Collisions/pickingInfo.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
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

it("previews a red tile grid and demolishes the rectangle selected by two taps", async () => {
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
  const engine = new NullEngine();
  const scene = new Scene(engine);
  vi.spyOn(scene, "pick").mockImplementation((x: number, z: number) => {
    const pick = new PickingInfo();
    pick.hit = true;
    pick.pickedPoint = new Vector3(x, 0, z);
    return pick;
  });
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

  const pointer = (type: string, x: number, z: number) => {
    const event = new Event(type);
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      button: { value: 0 },
      clientX: { value: x },
      clientY: { value: z },
    });
    canvas.dispatchEvent(event);
  };
  const previewTiles = () =>
    (scene.getMeshByName("demolish-preview")?.getTotalVertices() ?? 0) / 5;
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
  expect(previewTiles()).toBe(1);
  expect(onNotice).toHaveBeenLastCalledWith("Выберите противоположный угол.");
  pointer("pointermove", 5, 35);
  expect(previewTiles()).toBe(9);
  tap(5, 35);
  await vi.waitFor(() =>
    expect(demolish).toHaveBeenCalledWith({
      t: "demolish.area",
      min: [0, 1],
      max: [2, 3],
      layer: "upper",
    }),
  );
  expect(scene.getMeshByName("demolish-preview")).toBeNull();
  expect(onNotice).toHaveBeenLastCalledWith("Снесено: 9 тайлов.");
  expect(tool.isUnderBridge()).toBe(false);
  tool.setUnderBridge(true);
  tap(25, 15);
  tap(25, 15);
  await vi.waitFor(() =>
    expect(demolish).toHaveBeenLastCalledWith({
      t: "demolish.area",
      min: [2, 1],
      max: [2, 1],
      layer: "lower",
    }),
  );
  tool.setActive(false);
  expect(tool.isUnderBridge()).toBe(false);
  tool.dispose();
  scene.dispose();
  engine.dispose();
});
