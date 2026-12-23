import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Engine } from "@babylonjs/core/Engines/engine.js";
import { SceneInstrumentation } from "@babylonjs/core/Instrumentation/sceneInstrumentation.js";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { MENU_PLANET, PLANET_SEED } from "@vgdev/shared";
import { planetFraming } from "./framing";
import { planetMotion } from "./gestures";
import {
  atmosphereFragment,
  cloudFragment,
  spaceFragment,
  spaceVertex,
  sphereVertex,
  surfaceFragment,
} from "./shaders";
import { cityDirections } from "./terrain";

export function createMenuPlanetScene(
  engine: Engine,
  canvas: HTMLCanvasElement,
  yaw: number,
) {
  const scene = new Scene(engine);
  const performance = new SceneInstrumentation(scene);
  const camera = new FreeCamera("orbit-view", new Vector3(0, 0, -4), scene);
  camera.setTarget(Vector3.Zero());
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  const motion = planetMotion(yaw);
  const light = Vector3.FromArray(MENU_PLANET.light).normalize();

  function material(
    name: string,
    vertexSource: string,
    fragmentSource: string,
    blend = false,
  ) {
    const value = new ShaderMaterial(
      name,
      scene,
      { vertexSource, fragmentSource },
      {
        attributes: ["position"],
        uniforms: [
          "worldViewProjection",
          "uSeed",
          "uTime",
          "uLight",
          "uOrientation",
          "uCities",
        ],
        needAlphaBlending: blend,
      },
    );
    value.setFloat("uSeed", PLANET_SEED);
    value.setVector3("uLight", light);
    return value;
  }

  const sky = CreatePlane("starfield", { size: 2 }, scene);
  const stars = material("stars", spaceVertex, spaceFragment);
  stars.backFaceCulling = false;
  stars.disableDepthWrite = true;
  sky.material = stars;
  sky.alwaysSelectAsActiveMesh = true;

  function layer(
    name: string,
    radius: number,
    fragment: string,
    alphaIndex?: number,
  ) {
    const sphere = CreateSphere(
      name,
      {
        diameter: radius * 2,
        // Babylon adds two latitude intervals to the segments option.
        segments: MENU_PLANET.latitudeSegments - 2,
      },
      scene,
    );
    const shader = material(
      name,
      sphereVertex,
      fragment,
      alphaIndex !== undefined,
    );
    sphere.material = shader;
    sphere.renderingGroupId = 1;
    if (alphaIndex !== undefined) sphere.alphaIndex = alphaIndex;
    return { sphere, shader };
  }

  const surface = layer("surface", 1, surfaceFragment);
  surface.shader.setArray3("uCities", cityDirections().flat());
  const clouds = layer("clouds", MENU_PLANET.cloudRadius, cloudFragment, 0);
  const air = layer(
    "atmosphere",
    MENU_PLANET.atmosphereRadius,
    atmosphereFragment,
    1,
  );
  const layers = [surface, clouds, air];
  const orientation = new Float32Array(9);

  return {
    motion,
    ready: () =>
      Promise.all([
        stars.forceCompilationAsync(sky),
        ...layers.map(({ shader, sphere }) =>
          shader.forceCompilationAsync(sphere),
        ),
      ]),
    render(time: number, pose = motion.pose, center = 0) {
      const { yaw, pitch, zoom } = pose;
      const width = Math.max(1, canvas.clientWidth);
      const height = Math.max(1, canvas.clientHeight);
      const { horizon, viewHeight } = planetFraming(width, height, zoom);
      const viewWidth = (viewHeight * width) / height;
      const orbitTop = 1 + horizon * viewHeight;
      camera.orthoTop = orbitTop + (viewHeight / 2 - orbitTop) * center;
      camera.orthoBottom = camera.orthoTop - viewHeight;
      camera.orthoLeft = -viewWidth / 2;
      camera.orthoRight = viewWidth / 2;
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);
      orientation.set([
        cy,
        0,
        -sy,
        sy * sp,
        cp,
        cy * sp,
        sy * cp,
        -sp,
        cy * cp,
      ]);

      stars.setFloat("uTime", time);
      for (const { shader } of layers) {
        shader.setFloat("uTime", time);
        shader.setMatrix3x3("uOrientation", orientation);
      }
      scene.render();
      return performance.drawCallsCounter.current;
    },
    dispose() {
      performance.dispose();
      scene.dispose();
    },
  };
}
