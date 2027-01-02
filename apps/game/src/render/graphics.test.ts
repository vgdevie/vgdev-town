// @vitest-environment happy-dom
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { expect, it } from "vitest";
import { GraphicsController } from "./graphics";
import { DEFAULT_GRAPHICS_SETTINGS } from "./graphics-settings";

it("toggles natural color correction and restores the previous curves", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera("camera", Vector3.Zero(), scene);
  try {
    const processing = scene.imageProcessingConfiguration;
    const originalCurves = processing.colorCurves;
    const graphics = new GraphicsController(
      { engine, camera, textures: [] },
      { ...DEFAULT_GRAPHICS_SETTINGS, naturalColorCorrection: false },
      false,
    );

    expect(processing.colorCurvesEnabled).toBe(false);
    expect(processing.colorCurves).toBe(originalCurves);
    const enabled = {
      ...DEFAULT_GRAPHICS_SETTINGS,
      naturalColorCorrection: true,
    };
    graphics.apply(enabled);
    expect(processing.colorCurvesEnabled).toBe(true);
    expect(processing.colorCurves).not.toBe(originalCurves);
    expect(processing.colorCurves?.globalSaturation).toBeLessThan(0);

    graphics.apply({ ...enabled, chunkBorders: false });
    expect(processing.colorCurvesEnabled).toBe(true);
    graphics.apply({ ...enabled, naturalColorCorrection: false });
    expect(processing.colorCurvesEnabled).toBe(false);
    expect(processing.colorCurves).toBe(originalCurves);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

it("restores previously enabled scene color curves when the option is disabled", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera("camera", Vector3.Zero(), scene);
  try {
    const processing = scene.imageProcessingConfiguration;
    const originalCurves = processing.colorCurves;
    processing.colorCurvesEnabled = true;
    const graphics = new GraphicsController(
      { engine, camera, textures: [] },
      { ...DEFAULT_GRAPHICS_SETTINGS, naturalColorCorrection: true },
      false,
    );
    graphics.apply({
      ...DEFAULT_GRAPHICS_SETTINGS,
      naturalColorCorrection: false,
    });
    expect(processing.colorCurvesEnabled).toBe(true);
    expect(processing.colorCurves).toBe(originalCurves);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

it("keeps the same camera pass when crossing haze and tilt-shift thresholds", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera("camera", Vector3.Zero(), scene);
  try {
    const graphics = new GraphicsController(
      { engine, camera, textures: [], cameraEffects: true },
      { ...DEFAULT_GRAPHICS_SETTINGS, fxaa: false },
      false,
    );
    const pass = scene.postProcesses.find(
      (item) => item.name === "cityAtmosphere",
    );
    expect(pass).toBeDefined();
    for (const height of [160, 300, 301, 640, 300, 45, 10, 160]) {
      graphics.setViewHeight(height);
      expect(scene.postProcesses).toHaveLength(1);
      expect(scene.postProcesses[0]).toBe(pass);
    }
  } finally {
    scene.dispose();
    engine.dispose();
  }
});
