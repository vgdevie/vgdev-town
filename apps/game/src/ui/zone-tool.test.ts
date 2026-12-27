// @vitest-environment happy-dom
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PickingInfo } from "@babylonjs/core/Collisions/pickingInfo.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, expect, it, vi } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { SimulationClient } from "../bridge/simulation-client";
import { createZoneTool } from "./zone-tool";

const originalLanguage = navigator.language;

afterEach(() => {
  Object.defineProperty(navigator, "language", {
    configurable: true,
    value: originalLanguage,
  });
  vi.restoreAllMocks();
});

it("marks and clears a rectangle with two taps", () => {
  Object.defineProperty(navigator, "language", {
    configurable: true,
    value: "ru-RU",
  });
  const canvas = document.createElement("canvas");
  document.body.append(canvas);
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
  const engine = new NullEngine();
  const scene = new Scene(engine);
  vi.spyOn(scene, "pick").mockImplementation((x: number, z: number) => {
    const pick = new PickingInfo();
    pick.hit = true;
    pick.pickedPoint = new Vector3(x, 0, z);
    return pick;
  });
  const sendCommand = vi.fn();
  const client = { sendCommand } as unknown as SimulationClient;
  const onNotice = vi.fn();
  const meters = GAME_CONSTANTS.grid.metersPerTile;
  const tool = createZoneTool(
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
    client,
    vi.fn(),
    onNotice,
  );
  tool.setSelection({ zone: "residential", density: "medium" });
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
  tap(5, 35);
  expect(sendCommand).toHaveBeenCalledWith({
    t: "zone.set",
    rect: { min: [0, 1], max: [2, 3] },
    zone: "residential",
    density: "medium",
  });

  tool.setClear(true);
  tool.setActive(true);
  tap(25, 15);
  tap(5, 35);
  expect(sendCommand).toHaveBeenLastCalledWith({
    t: "zone.clear",
    rect: { min: [0, 1], max: [2, 3] },
  });
  tool.dispose();
  scene.dispose();
  engine.dispose();
});
