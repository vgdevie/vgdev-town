import { expect, test } from "@playwright/test";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";

test.setTimeout(120_000);
const sceneReady = { timeout: 60_000 };

test("terrain outside shadow depth remains lit while rotating @terrain", async ({
  page,
}) => {
  await page.goto("/?test=grid_basic");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    sceneReady,
  );
  const samples = await page.evaluate(async () => {
    const { createRenderer } = await import("/src/render/engine.ts");
    const { createGameScene } = await import("/src/render/scene.ts");
    const { createCamera } = await import("/src/camera/camera-controller.ts");
    const { TerrainShadows, receiveTerrainShadows } =
      await import("/src/render/terrain-shadows.ts");
    const { DEFAULT_GRAPHICS_SETTINGS } =
      await import("/src/render/graphics-settings.ts");
    const canvas = document.createElement("canvas");
    canvas.style.width = "128px";
    canvas.style.height = "128px";
    document.body.append(canvas);
    const { engine } = await createRenderer(canvas, {
      ...DEFAULT_GRAPHICS_SETTINGS,
      backend: "webgl2",
      msaa: false,
    });
    const { scene, ground } = createGameScene(engine, 4);
    const shadows = new TerrainShadows(scene, 512);
    try {
      const camera = createCamera("shadow-depth-camera", scene, canvas);
      scene.activeCamera = camera;
      camera.orthoLeft = camera.orthoBottom = -10;
      camera.orthoRight = camera.orthoTop = 10;
      const material = ground.material as StandardMaterial;
      material.emissiveTexture = null;
      material.diffuseColor.set(0, 0, 0);
      material.specularColor.set(0, 0, 0);
      material.emissiveColor.set(100 / 255, 140 / 255, 80 / 255);
      receiveTerrainShadows(material);
      ground.receiveShadows = true;
      const caster = ground.clone("near-caster");
      if (!caster) throw new Error("Missing shadow caster");
      caster.computeWorldMatrix(true);
      shadows.add(caster);
      shadows.setEnabled(true);
      shadows.update(camera);
      const sun = scene.getLightByName("terrain-sun");
      if (!sun || !("direction" in sun)) throw new Error("Missing sun");
      const direction = sun.direction as typeof camera.position;
      const receiver = direction.scale(camera.radius * 4);
      ground.position.copyFrom(receiver);
      camera.target.copyFrom(receiver);
      await scene.whenReadyAsync();
      const samples: number[][] = [];
      for (let step = 0; step < 8; step++) {
        camera.alpha = (step * Math.PI) / 4;
        scene.render();
        const pixels = await engine.readPixels(
          Math.floor(engine.getRenderWidth() / 2),
          Math.floor(engine.getRenderHeight() / 2),
          1,
          1,
        );
        samples.push(
          Array.from(new Uint8Array(pixels.buffer, pixels.byteOffset, 3)),
        );
      }
      return samples;
    } finally {
      shadows.dispose();
      scene.dispose();
      engine.dispose();
      canvas.remove();
    }
  });
  for (const sample of samples) expect(sample).toEqual([100, 140, 80]);
});

test("grid_basic visual regression @chunks", async ({ page }) => {
  await page.goto("/?test=grid_basic");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    sceneReady,
  );
  if (process.env.VISUAL_TEST_PERTURB === "1") {
    await page.addStyleTag({ content: ".game-canvas { filter: invert(1); }" });
  }
  await expect(page.locator(".game-canvas")).toHaveScreenshot(
    "grid-basic.png",
    {
      animations: "disabled",
      threshold: 0,
      maxDiffPixels: 0,
    },
  );
});

test("natural color correction changes the scene and restores its original colors @chunks", async ({
  page,
}) => {
  const capture = async (enabled: boolean) => {
    await page.goto(`/?test=grid_basic${enabled ? "&colorCorrection=on" : ""}`);
    await expect(page.locator("#app")).toHaveAttribute(
      "data-test-ready",
      "true",
      sceneReady,
    );
    return page.locator(".game-canvas").screenshot();
  };
  const original = await capture(false);
  const corrected = await capture(true);
  const restored = await capture(false);
  expect(restored.equals(original)).toBe(true);
  const changedPixels = await page.evaluate(
    async ([before, after]) => {
      const readPixels = async (base64: string) => {
        const image = await createImageBitmap(
          await (await fetch(`data:image/png;base64,${base64}`)).blob(),
        );
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Missing image comparison context.");
        context.drawImage(image, 0, 0);
        image.close();
        return context.getImageData(0, 0, canvas.width, canvas.height).data;
      };
      const [oldPixels, newPixels] = await Promise.all([
        readPixels(before),
        readPixels(after),
      ]);
      let changed = 0;
      for (let index = 0; index < oldPixels.length; index += 4) {
        if (
          Math.max(
            Math.abs(oldPixels[index] - newPixels[index]),
            Math.abs(oldPixels[index + 1] - newPixels[index + 1]),
            Math.abs(oldPixels[index + 2] - newPixels[index + 2]),
          ) >= 2
        ) {
          changed++;
        }
      }
      return changed;
    },
    [original.toString("base64"), corrected.toString("base64")],
  );
  expect(changedPixels).toBeGreaterThan(10000);
});

test("natural color correction switches on a live scene without reloading @chunks", async ({
  page,
}) => {
  await page.goto("/?test=grid_basic");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    sceneReady,
  );
  const result = await page.evaluate(async () => {
    const { createRenderer } = await import("/src/render/engine.ts");
    const { createGameScene } = await import("/src/render/scene.ts");
    const { createCamera } = await import("/src/camera/camera-controller.ts");
    const { GraphicsController } = await import("/src/render/graphics.ts");
    const { DEFAULT_GRAPHICS_SETTINGS } =
      await import("/src/render/graphics-settings.ts");
    const canvas = document.createElement("canvas");
    canvas.style.width = "128px";
    canvas.style.height = "128px";
    document.body.append(canvas);
    const settings = {
      ...DEFAULT_GRAPHICS_SETTINGS,
      backend: "webgl2" as const,
      msaa: false,
      renderScale: 1,
      naturalColorCorrection: false,
    };
    const renderer = await createRenderer(canvas, settings);
    const { scene, gridTexture } = createGameScene(renderer.engine);
    try {
      const camera = createCamera("color-correction-test", scene, canvas);
      scene.activeCamera = camera;
      const graphics = new GraphicsController(
        { engine: renderer.engine, camera, textures: [gridTexture] },
        settings,
        false,
      );
      const capture = async () => {
        await scene.whenReadyAsync();
        scene.render();
        const pixels = await renderer.engine.readPixels(
          0,
          0,
          renderer.engine.getRenderWidth(),
          renderer.engine.getRenderHeight(),
        );
        return new Uint8Array(
          pixels.buffer,
          pixels.byteOffset,
          pixels.byteLength,
        ).slice();
      };
      const original = await capture();
      graphics.apply({ ...settings, naturalColorCorrection: true });
      const corrected = await capture();
      graphics.apply(settings);
      const restored = await capture();
      let changed = 0;
      let notRestored = 0;
      for (let index = 0; index < original.length; index += 4) {
        if (
          Math.max(
            Math.abs(original[index] - corrected[index]),
            Math.abs(original[index + 1] - corrected[index + 1]),
            Math.abs(original[index + 2] - corrected[index + 2]),
          ) >= 2
        ) {
          changed++;
        }
        if (
          original[index] !== restored[index] ||
          original[index + 1] !== restored[index + 1] ||
          original[index + 2] !== restored[index + 2]
        ) {
          notRestored++;
        }
      }
      return { changed, notRestored };
    } finally {
      scene.dispose();
      renderer.engine.dispose();
      canvas.remove();
    }
  });
  expect(result.changed).toBeGreaterThan(1000);
  expect(result.notRestored).toBe(0);
});
