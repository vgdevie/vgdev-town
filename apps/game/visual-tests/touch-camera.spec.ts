import { expect, test } from "@playwright/test";
import { GAME_CONSTANTS } from "../../../packages/shared/constants";
import { openSourceHarness } from "./source-harness";

test("camera starts diagonally, compass points north, and touch taps focus @ui", async ({
  page,
}) => {
  await openSourceHarness(page);
  const result = await page.evaluate(async () => {
    const { attachCameraControls, createCamera } =
      await import("/src/camera/camera-controller.ts");
    const { createRenderer } = await import("/src/render/engine.ts");
    const { createGameScene } = await import("/src/render/scene.ts");
    const { DEFAULT_GRAPHICS_SETTINGS } =
      await import("/src/render/graphics-settings.ts");
    const canvas = document.createElement("canvas");
    canvas.style.width = "400px";
    canvas.style.height = "400px";
    canvas.style.position = "fixed";
    canvas.style.top = "0";
    canvas.style.left = "0";
    document.body.append(canvas);
    canvas.setPointerCapture = () => {};
    canvas.hasPointerCapture = () => false;
    const renderer = await createRenderer(canvas, DEFAULT_GRAPHICS_SETTINGS);
    const { scene, ground } = createGameScene(renderer.engine);
    const camera = createCamera("touch-test", scene, canvas);
    const initialAlpha = camera.alpha;
    const initialBeta = camera.beta;
    scene.activeCamera = camera;
    const button = document.createElement("button");
    const controls = attachCameraControls(
      camera,
      canvas,
      (mesh) => mesh === ground,
      scene,
      button,
    );
    await scene.whenReadyAsync();
    scene.render();
    const rect = canvas.getBoundingClientRect();
    const x = rect.left + rect.width * 0.7;
    const y = rect.top + rect.height * 0.7;
    const pick = scene.pick(
      x - rect.left,
      y - rect.top,
      (mesh) => mesh === ground,
    );
    for (let i = 0; i < 2; i++) {
      for (const type of ["pointerdown", "pointerup"]) {
        canvas.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 1,
            pointerType: "touch",
            clientX: x,
            clientY: y,
          }),
        );
      }
    }
    const target = {
      x: camera.target.x,
      z: camera.target.z,
      hit: pick?.hit,
      point: pick?.pickedPoint && {
        x: pick.pickedPoint.x,
        z: pick.pickedPoint.z,
      },
    };
    button.click();
    const compassAlpha = camera.alpha;
    canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: -180 }));
    const viewHeight = () => camera.orthoTop! - camera.orthoBottom!;
    const savedHeight = viewHeight();
    controls.setFlight(1);
    const farHeight = viewHeight();
    controls.setFlight(0.5);
    const halfwayHeight = viewHeight();
    controls.setFlight(0);
    const restoredHeight = viewHeight();
    controls.dispose();
    scene.dispose();
    renderer.engine.dispose();
    canvas.remove();
    return {
      ...target,
      initialAlpha,
      initialBeta,
      compassAlpha,
      savedHeight,
      farHeight,
      halfwayHeight,
      restoredHeight,
    };
  });
  expect(result.initialAlpha - result.compassAlpha).toBeCloseTo(Math.PI / 4);
  expect(result.initialBeta).toBeCloseTo(Math.PI / 3);
  expect(result.farHeight).toBe(
    GAME_CONSTANTS.grid.metersPerSimulationRegionEdge,
  );
  expect(result.halfwayHeight).toBeGreaterThan(result.savedHeight);
  expect(result.halfwayHeight).toBeLessThan(result.farHeight);
  expect(result.restoredHeight).toBe(result.savedHeight);
  expect(Math.cos(result.compassAlpha)).toBeCloseTo(
    -GAME_CONSTANTS.camera.northDirectionX,
  );
  expect(Math.sin(result.compassAlpha)).toBeCloseTo(
    -GAME_CONSTANTS.camera.northDirectionZ,
  );
  expect(result.hit).toBe(true);
  expect(result.point).toBeTruthy();
  if (!result.point) throw new Error("Expected a picked ground point.");
  const tolerance = GAME_CONSTANTS.grid.metersPerPixel / 2;
  expect(Math.abs(result.x - result.point.x)).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(result.z - result.point.z)).toBeLessThanOrEqual(tolerance);
});
