import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { expect, it } from "vitest";
import { receiveTerrainShadows, TerrainShadows } from "./terrain-shadows";

it("generates WGSL without GLSL ternaries for shadow receivers", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const material = new StandardMaterial("receiver", scene);
  receiveTerrainShadows(material);
  const code = material.pluginManager
    ?.getPlugin("baked-terrain-shadows")
    ?.getCustomCode(
      "fragment",
      ShaderLanguage.WGSL,
    )?.CUSTOM_FRAGMENT_BEFORE_LIGHTS;
  expect(code).toContain("softTangent");
  expect(code).not.toContain("?");
  scene.dispose();
  engine.dispose();
});

it("fits the shadow map to the camera view instead of every caster", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new ArcRotateCamera(
    "camera",
    Math.PI / 4,
    Math.PI / 3,
    GAME_CONSTANTS.grid.metersPerSimulationRegionEdge,
    Vector3.Zero(),
    scene,
  );
  const half = GAME_CONSTANTS.grid.metersPerTile;
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  camera.orthoLeft = -half;
  camera.orthoRight = half;
  camera.orthoBottom = -half;
  camera.orthoTop = half;
  scene.activeCamera = camera;
  const shadows = new TerrainShadows(
    scene,
    GAME_CONSTANTS.graphics.testShadowMapSize,
  );
  const near = MeshBuilder.CreateBox("near", { size: 1 }, scene);
  const far = MeshBuilder.CreateBox("far", { size: 1 }, scene);
  far.position.x = GAME_CONSTANTS.grid.metersPerSimulationRegionEdge;
  shadows.add(near);
  shadows.add(far);
  shadows.setEnabled(true);
  camera.getViewMatrix(true);
  shadows.update(camera);
  const generator = scene.getLightByName("terrain-sun")?.getShadowGenerator();
  if (!(generator instanceof ShadowGenerator))
    throw new Error("Shadow generator is unavailable.");
  const transform = generator.getTransformMatrix();
  const project = (point: Vector3) =>
    Vector3.TransformCoordinates(point, transform);
  const inside = (point: Vector3) =>
    Math.abs(point.x) <= 1 && Math.abs(point.y) <= 1;
  expect(inside(project(near.position))).toBe(true);
  expect(inside(project(far.position))).toBe(false);
  const before = transform.clone();
  camera.alpha += Math.PI / 7;
  camera.getViewMatrix(true);
  scene.incrementRenderId();
  shadows.update(camera);
  expect(Array.from(generator.getTransformMatrix().m)).toEqual(
    Array.from(before.m),
  );
  shadows.dispose();
  scene.dispose();
  engine.dispose();
});

it("keeps the shadow projection stable through a full rotation at a zoom threshold", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const tile = GAME_CONSTANTS.grid.metersPerTile;
  const target = new Vector3(tile * 1000, 0, -tile * 1000);
  const camera = new ArcRotateCamera(
    "camera",
    0,
    Math.PI / 3,
    GAME_CONSTANTS.grid.metersPerSimulationRegionEdge,
    target,
    scene,
  );
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  camera.orthoLeft = -tile * 3;
  camera.orthoRight = tile * 3;
  const casterHalfHeight = 0.5;
  const radius = tile * 8;
  const halfHeight =
    Math.sqrt(radius ** 2 - (tile * 3) ** 2 - casterHalfHeight ** 2) *
      Math.cos(camera.beta) -
    casterHalfHeight * Math.sin(camera.beta);
  camera.orthoTop = halfHeight;
  camera.orthoBottom = -halfHeight;
  scene.activeCamera = camera;

  const shadows = new TerrainShadows(
    scene,
    GAME_CONSTANTS.graphics.testShadowMapSize,
  );
  const caster = MeshBuilder.CreateBox(
    "wide-caster",
    {
      width: GAME_CONSTANTS.grid.metersPerSimulationRegionEdge * 4,
      height: casterHalfHeight * 2,
      depth: GAME_CONSTANTS.grid.metersPerSimulationRegionEdge * 4,
    },
    scene,
  );
  caster.position.copyFrom(target);
  caster.computeWorldMatrix(true);
  shadows.add(caster);
  shadows.setEnabled(true);
  const generator = scene.getLightByName("terrain-sun")?.getShadowGenerator();
  if (!generator) throw new Error("Shadow generator is unavailable.");

  let first: number[] | undefined;
  for (let step = 0; step < 32; step++) {
    camera.alpha = (step * Math.PI) / 16;
    camera.getViewMatrix(true);
    scene.incrementRenderId();
    shadows.update(camera);
    const matrix = Array.from(generator.getTransformMatrix().m);
    if (first) expect(matrix).toEqual(first);
    else first = matrix;
  }
  shadows.dispose();
  scene.dispose();
  engine.dispose();
});

it("covers the visible height range while fitting each light-space axis", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const side = GAME_CONSTANTS.grid.metersPerSimulationRegionEdge;
  const height = GAME_CONSTANTS.terrain.heightStepMeters;
  const camera = new ArcRotateCamera(
    "camera",
    0,
    Math.PI / 3,
    side,
    Vector3.Zero(),
    scene,
  );
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  camera.orthoLeft = -side / 4;
  camera.orthoRight = side / 4;
  camera.orthoBottom = -side / 6;
  camera.orthoTop = side / 6;
  scene.activeCamera = camera;

  const shadows = new TerrainShadows(
    scene,
    GAME_CONSTANTS.graphics.testShadowMapSize,
  );
  const caster = MeshBuilder.CreateBox(
    "wide-caster",
    { width: side * 4, height: height * 2, depth: side * 4 },
    scene,
  );
  shadows.add(caster);
  shadows.setEnabled(true);
  const generator = scene.getLightByName("terrain-sun")?.getShadowGenerator();
  if (!(generator instanceof ShadowGenerator))
    throw new Error("Shadow generator is unavailable.");

  for (let step = 0; step < 16; step++) {
    camera.alpha = (step * Math.PI) / 8;
    const inverseView = camera.getViewMatrix(true).clone().invert();
    const forward = camera.getDirection(Vector3.Forward());
    scene.incrementRenderId();
    shadows.update(camera);
    const transform = generator.getTransformMatrix();
    expect(2 / generator.projectionMatrix.m[5]).toBeLessThan(
      (2 / generator.projectionMatrix.m[0]) * 0.75,
    );
    for (const x of [camera.orthoLeft, camera.orthoRight]) {
      for (const y of [camera.orthoBottom, camera.orthoTop]) {
        const origin = Vector3.TransformCoordinates(
          new Vector3(x, y, 0),
          inverseView,
        );
        for (const yWorld of [-height, height]) {
          const point = origin.add(
            forward.scale((yWorld - origin.y) / forward.y),
          );
          const projected = Vector3.TransformCoordinates(point, transform);
          expect(Math.abs(projected.x)).toBeLessThanOrEqual(1);
          expect(Math.abs(projected.y)).toBeLessThanOrEqual(1);
        }
      }
    }
  }
  shadows.remove(caster);
  const smallCaster = MeshBuilder.CreateBox(
    "small-caster",
    { width: side / 4, height: height * 2, depth: side / 8 },
    scene,
  );
  smallCaster.position.set(height, 0, -height);
  smallCaster.computeWorldMatrix(true);
  shadows.add(smallCaster);
  scene.incrementRenderId();
  shadows.update(camera);
  const transform = generator.getTransformMatrix();
  for (const corner of smallCaster.getBoundingInfo().boundingBox.vectorsWorld) {
    const projected = Vector3.TransformCoordinates(corner, transform);
    expect(Math.abs(projected.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(projected.y)).toBeLessThanOrEqual(1);
  }
  shadows.dispose();
  scene.dispose();
  engine.dispose();
});
