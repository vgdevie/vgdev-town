import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { expect, it } from "vitest";
import { shiftedOrigin } from "./chunk-plan";

it("preserves projected positions when camera and meshes are rebased together", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new ArcRotateCamera(
    "test",
    1.2,
    Math.PI / 3,
    640,
    new Vector3(2001, 0, -30),
    scene,
  );
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  camera.orthoLeft = -100;
  camera.orthoRight = 100;
  camera.orthoTop = 100;
  camera.orthoBottom = -100;
  camera.getViewMatrix(true);
  camera.getProjectionMatrix(true);
  const point = new Vector3(2020, 0, 10);
  const before = Vector3.TransformCoordinates(
    point,
    camera.getTransformationMatrix(),
  );
  const origin = shiftedOrigin(camera.target.x, camera.target.z, 0, 0);
  if (!origin) throw new Error("Expected an origin shift.");
  camera.target.subtractInPlace(new Vector3(origin[0], 0, origin[1]));
  point.subtractInPlace(new Vector3(origin[0], 0, origin[1]));
  camera.getViewMatrix(true);
  const after = Vector3.TransformCoordinates(
    point,
    camera.getTransformationMatrix(),
  );
  expect(after.x).toBeCloseTo(before.x, 5);
  expect(after.y).toBeCloseTo(before.y, 5);
  scene.dispose();
  engine.dispose();
});
