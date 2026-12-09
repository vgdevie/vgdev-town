// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { PickingInfo } from "@babylonjs/core/Collisions/pickingInfo.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import {
  GAME_CONSTANTS,
  type RoadRulersResultMessage,
  type SimWorkerCommand,
} from "@vgdev/shared";
import { createRoadTools, roadPathFromTiles } from "./road-tools";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function setupRoadTools() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const canvas = document.createElement("canvas");
  document.body.append(canvas);
  canvas.setPointerCapture = vi.fn();
  canvas.hasPointerCapture = () => false;
  const meters = GAME_CONSTANTS.grid.metersPerTile;
  const tileOutline = vi.fn((x: number, z: number) => [
    new Vector3(x * meters, 0, z * meters),
    new Vector3((x + 1) * meters, 0, z * meters),
    new Vector3((x + 1) * meters, 0, (z + 1) * meters),
    new Vector3(x * meters, 0, (z + 1) * meters),
    new Vector3(x * meters, 0, z * meters),
  ]);
  const requestRulers = vi.fn(
    async (
      command: Extract<SimWorkerCommand, { t: "road.rulers" }>,
    ): Promise<RoadRulersResultMessage> => ({
      t: "road.rulers.result",
      requestId: command.requestId,
      startOk: true,
      directions: [
        {
          dx: 1,
          dz: 0,
          tiles: Array.from({ length: 10 }, (_, index) => ({
            tile: [command.start[0] + index + 1, command.start[1]],
            class: "flat",
          })),
        },
      ],
    }),
  );
  const buildRoad = vi.fn(async () => {});
  const onError = vi.fn();
  const onLevelChange = vi.fn();
  const tools = createRoadTools(
    document.body,
    canvas,
    scene,
    { isGround: () => true, tileOutline },
    { minX: 0, minZ: 0, maxX: 31, maxZ: 31 },
    () => [0, 0],
    requestRulers,
    buildRoad,
    onError,
    vi.fn(),
    onLevelChange,
    vi.fn(),
  );
  const press = (id: string) => {
    const button = tools
      .getSubmenuRows()
      .flatMap((row) => row.buttons)
      .find((button) => button.id === id);
    expect(button).toBeDefined();
    button?.onPress();
  };
  const tap = async (x: number, z: number) => {
    const pick = new PickingInfo();
    pick.hit = true;
    pick.pickedPoint = new Vector3((x + 0.5) * meters, 0, (z + 0.5) * meters);
    vi.spyOn(scene, "pick").mockReturnValue(pick);
    canvas.dispatchEvent(
      new PointerEvent("pointerdown", { pointerId: 1, button: 0 }),
    );
    canvas.dispatchEvent(
      new PointerEvent("pointerup", { pointerId: 1, button: 0 }),
    );
    await vi.waitFor(() =>
      expect(tools.getSubmenuRows().length).toBeGreaterThan(0),
    );
    await Promise.resolve();
  };
  const dispose = () => {
    tools.dispose();
    scene.dispose();
    engine.dispose();
  };
  return {
    tools,
    scene,
    requestRulers,
    buildRoad,
    onError,
    onLevelChange,
    press,
    tap,
    dispose,
  };
}

describe("road tool segments", () => {
  it("does not draw blocked road or bridge ruler tiles, even before a valid farther endpoint", async () => {
    const fixture = setupRoadTools();
    fixture.requestRulers.mockResolvedValueOnce({
      t: "road.rulers.result",
      requestId: 0,
      startOk: true,
      directions: [
        {
          dx: -1,
          dz: 0,
          tiles: [
            { tile: [1, 2], class: "blocked", reason: "footprint_occupied" },
          ],
        },
        {
          dx: 1,
          dz: 0,
          tiles: [
            { tile: [3, 2], class: "blocked", reason: "ramp_too_short" },
            { tile: [8, 2], class: "changed" },
          ],
        },
      ],
    });
    fixture.tools.activate("street");
    await fixture.tap(2, 2);
    expect(document.querySelector('[data-tile="1,2"]')).toBeNull();
    expect(document.querySelector('[data-tile="3,2"]')).toBeNull();
    expect(fixture.scene.getMeshByName("road-ruler-blocked")).toBeNull();
    expect(document.querySelector('[data-tile="8,2"]')).not.toBeNull();
    await fixture.tap(8, 2);
    expect(fixture.buildRoad).toHaveBeenCalledOnce();
    fixture.dispose();
  });
  it("starts at the level chosen by the eyedropper", async () => {
    const fixture = setupRoadTools();
    fixture.tools.activate("highway");
    fixture.tools.setLevel(2);
    expect(fixture.onLevelChange).toHaveBeenLastCalledWith(2);
    await fixture.tap(2, 2);
    expect(fixture.requestRulers).toHaveBeenLastCalledWith(
      expect.objectContaining({
        profile: "highway",
        startLevel: 2,
        endLevel: 2,
      }),
    );
    fixture.dispose();
  });
  it("toggles constant height after choosing the start and refreshes rulers", async () => {
    const fixture = setupRoadTools();
    fixture.tools.activate("street");
    await fixture.tap(2, 2);
    fixture.press("road-end-level-increase");
    await vi.waitFor(() =>
      expect(fixture.requestRulers).toHaveBeenLastCalledWith(
        expect.objectContaining({ endLevel: 1, constantHeight: false }),
      ),
    );
    fixture.press("road-constant-height-toggle");
    await vi.waitFor(() =>
      expect(fixture.requestRulers).toHaveBeenLastCalledWith(
        expect.objectContaining({
          startLevel: 0,
          endLevel: 0,
          constantHeight: true,
        }),
      ),
    );
    const endRow = fixture.tools
      .getSubmenuRows()
      .find((row) => row.id === "road-end-level");
    expect(endRow?.buttons.every((button) => button.unavailableReason)).toBe(
      true,
    );
    fixture.press("road-constant-height-toggle");
    expect(
      fixture.tools.getSubmenuRows().find((row) => row.id === "road-end-level")
        ?.buttons[1].unavailableReason,
    ).toBeUndefined();
    expect(fixture.onError).not.toHaveBeenCalled();
    fixture.dispose();
  });
  it("keeps the join toggle in phase two and refreshes rulers when changed", async () => {
    const fixture = setupRoadTools();
    fixture.tools.activate("street");
    await fixture.tap(2, 2);
    const row = () =>
      fixture.tools.getSubmenuRows().find((item) => item.id === "road-join");
    expect(row()?.buttons[0].active).toBe(true);

    fixture.press("road-join-toggle");
    await vi.waitFor(() =>
      expect(fixture.requestRulers).toHaveBeenLastCalledWith(
        expect.objectContaining({ join: false }),
      ),
    );
    expect(row()?.buttons[0].active).toBe(false);

    fixture.press("road-join-toggle");
    await vi.waitFor(() =>
      expect(fixture.requestRulers).toHaveBeenLastCalledWith(
        expect.objectContaining({ join: true }),
      ),
    );
    expect(row()?.buttons[0].active).toBe(true);
    fixture.dispose();
  });

  it("labels ground-level ruler tiles by distance and finishes without chaining", async () => {
    const fixture = setupRoadTools();
    fixture.tools.activate("street");
    fixture.press("road-start-level-increase");
    await fixture.tap(2, 2);
    expect(document.querySelector('[data-tile="12,2"]')?.textContent).toBe(
      "10",
    );
    const rulerMesh = fixture.scene.getMeshByName("road-ruler-flat");
    const positions = rulerMesh?.getVerticesData("position");
    expect(positions).toBeDefined();
    expect(
      positions?.filter((_, index) => index % 3 === 1).every((y) => y === 0),
    ).toBe(true);
    await fixture.tap(12, 2);
    await vi.waitFor(() => expect(fixture.buildRoad).toHaveBeenCalledTimes(1));
    expect(fixture.buildRoad).toHaveBeenCalledWith(
      expect.objectContaining({
        path: Array.from({ length: 11 }, (_, index) => [index + 2, 2]),
        startLevel: 1,
        endLevel: 1,
      }),
    );
    expect(
      fixture.tools
        .getSubmenuRows()
        .some((row) => row.id === "road-start-level"),
    ).toBe(true);
    expect(document.querySelector(".road-ruler__distance")).toBeNull();
    expect(fixture.requestRulers).toHaveBeenCalledTimes(1);
    await fixture.tap(15, 2);
    expect(fixture.buildRoad).toHaveBeenCalledTimes(1);
    expect(fixture.requestRulers).toHaveBeenLastCalledWith(
      expect.objectContaining({ start: [15, 2] }),
    );
    fixture.dispose();
  });

  it("resets the selected level on exit even when a build is pending", async () => {
    const fixture = setupRoadTools();
    let finishBuild: (() => void) | undefined;
    fixture.buildRoad.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishBuild = resolve;
        }),
    );
    fixture.tools.activate("street");
    fixture.press("road-start-level-increase");
    expect(fixture.onLevelChange).toHaveBeenLastCalledWith(1);
    await fixture.tap(2, 2);
    await fixture.tap(5, 2);
    fixture.tools.deactivate();
    expect(fixture.onLevelChange).toHaveBeenLastCalledWith(0);
    finishBuild?.();
    await Promise.resolve();
    fixture.tools.activate("highway");
    expect(
      fixture.tools
        .getSubmenuRows()
        .find((row) => row.id === "road-start-level")?.value,
    ).toBe(0);
    expect(document.querySelector(".road-ruler__distance")).toBeNull();
    fixture.dispose();
  });

  it("selects the final level only after a segment has been built", async () => {
    const fixture = setupRoadTools();
    fixture.tools.activate("street");
    fixture.press("road-start-level-increase");
    await fixture.tap(2, 2);
    fixture.press("road-end-level-increase");
    expect(fixture.onLevelChange).toHaveBeenLastCalledWith(1);
    await fixture.tap(5, 2);
    await vi.waitFor(() =>
      expect(fixture.onLevelChange).toHaveBeenLastCalledWith(2),
    );
    fixture.dispose();
  });
});

describe("roadPathFromTiles", () => {
  const bounds = { minX: -4, minZ: -4, maxX: 4, maxZ: 4 };

  it("creates straight and 45-degree paths in all eight directions", () => {
    const directions = [
      [0, -1],
      [1, -1],
      [1, 0],
      [1, 1],
      [0, 1],
      [-1, 1],
      [-1, 0],
      [-1, -1],
    ] as const;
    for (const [stepX, stepZ] of directions) {
      expect(roadPathFromTiles([0, 0], [stepX * 3, stepZ * 3], bounds)).toEqual(
        [
          [0, 0],
          [stepX, stepZ],
          [stepX * 2, stepZ * 2],
          [stepX * 3, stepZ * 3],
        ],
      );
    }
    expect(roadPathFromTiles([0, 0], [3, 2], bounds)).toEqual([
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
    ]);
  });

  it("rejects zero-length and out-of-bounds paths", () => {
    expect(roadPathFromTiles([0, 0], [0, 0], bounds)).toBeUndefined();
    expect(roadPathFromTiles([0, 0], [5, 0], bounds)).toBeUndefined();
    expect(roadPathFromTiles([-5, 0], [-3, 0], bounds)).toBeUndefined();
  });
});
