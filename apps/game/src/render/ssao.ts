/** createSsao: optional screen-space ambient occlusion for the city camera, loaded on demand. */
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.multiRender.js";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.rawTexture.js";
import "@babylonjs/core/Engines/Extensions/engine.rawTexture.js";
import "@babylonjs/core/Rendering/prePassRendererSceneComponent.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { SSAO2RenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/ssao2RenderingPipeline.js";
import { GAME_CONSTANTS } from "@vgdev/shared";

const graphics = GAME_CONSTANTS.graphics;

export function createSsao(camera: Camera, msaa: boolean) {
  const scene = camera.getScene();
  const laterPasses = camera._postProcesses.filter((pass) => pass !== null);
  const pipeline = new SSAO2RenderingPipeline(
    "citySsao",
    scene,
    { ssaoRatio: 1, blurRatio: 1 },
    [camera],
  );
  pipeline.radius = graphics.ssaoRadiusMeters;
  pipeline.totalStrength = graphics.ssaoStrength;
  pipeline.samples = graphics.ssaoSamples;
  pipeline.minZAspect = graphics.ssaoMinZAspect;
  pipeline.base = 0;
  pipeline.maxZ = camera.maxZ;
  pipeline.expensiveBlur = true;
  pipeline.textureSamples = msaa ? graphics.msaaSamples : 1;
  // Occlusion must be applied to the scene before haze, tilt-shift and FXAA.
  for (const pass of laterPasses) {
    camera.detachPostProcess(pass);
    camera.attachPostProcess(pass);
  }
  return {
    dispose(): void {
      pipeline.dispose();
      scene.disablePrePassRenderer();
    },
  };
}
