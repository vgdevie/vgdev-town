import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import "@babylonjs/core/Culling/ray.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS, type TripMarkerKind } from "@vgdev/shared";
import { expect, it, vi } from "vitest";
import { TripMarkerOverlay } from "./trip-marker-overlay";

vi.mock("@babylonjs/core/Materials/Textures/dynamicTexture.js", () => ({
  DynamicTexture: class {
    getContext() {
      return {
        clearRect() {},
        beginPath() {},
        roundRect() {},
        fill() {},
        fillText() {},
      };
    }
    update() {}
    dispose() {}
  },
}));

it("keeps all marker kinds anchored while billboarding, rebasing and streaming", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new ArcRotateCamera(
    "camera",
    -Math.PI / 4,
    Math.PI / 3,
    100,
    Vector3.Zero(),
    scene,
  );
  scene.activeCamera = camera;
  const kinds: TripMarkerKind[] = ["home", "work", "shop", "depot"];
  let loaded = true;
  const overlay = new TripMarkerOverlay(scene, {
    tileOutline: () =>
      loaded
        ? [
            new Vector3(0, 10, 0),
            new Vector3(10, 10, 0),
            new Vector3(10, 12, 10),
            new Vector3(0, 10, 10),
            new Vector3(0, 10, 0),
          ]
        : undefined,
  });
  const render = () => {
    camera.getViewMatrix(true);
    scene.onBeforeRenderObservable.notifyObservers(scene);
  };
  const checkPositions = (originX = 0, originZ = 0) => {
    for (const [index, kind] of kinds.entries()) {
      const mesh = scene.getMeshByName(`trip-marker-${kind}-${index + 1}`);
      if (!(mesh instanceof Mesh)) throw new Error("Missing marker mesh.");
      expect(mesh.isEnabled()).toBe(true);
      const world = mesh
        .thinInstanceGetWorldMatrices()[0]
        .multiply(mesh.computeWorldMatrix(true));
      const position = world.getTranslation();
      expect(position.x).toBeCloseTo((index + 0.5) * 10 - originX);
      expect(position.y).toBeCloseTo(
        12 +
          GAME_CONSTANTS.debug.tripMarkerTerrainOffsetMeters +
          GAME_CONSTANTS.debug.tripMarkerIconSizeMeters / 2,
      );
      expect(position.z).toBeCloseTo(25 - originZ);
      const normal = Vector3.TransformNormal(
        new Vector3(0, 0, 1),
        world,
      ).normalize();
      expect(
        Math.abs(Vector3.Dot(normal, camera.getForwardRay().direction)),
      ).toBeCloseTo(1);
    }
  };
  try {
    overlay.setMarkers(
      kinds.map((kind, index) => ({
        kind,
        size: index + 1,
        x: index,
        z: 2,
      })),
    );
    render();
    checkPositions();
    camera.alpha += Math.PI / 2;
    render();
    checkPositions();
    overlay.setOrigin(160, -160);
    render();
    checkPositions(160, -160);

    loaded = false;
    overlay.refreshChunk(0, 0);
    expect(scene.getMeshByName("trip-marker-home-1")?.isEnabled()).toBe(false);
    loaded = true;
    overlay.refreshChunk(0, 0);
    checkPositions(160, -160);

    overlay.setMarkers([]);
    for (const [index, kind] of kinds.entries()) {
      expect(
        scene.getMeshByName(`trip-marker-${kind}-${index + 1}`)?.isEnabled(),
      ).toBe(false);
    }
  } finally {
    overlay.dispose();
    scene.dispose();
    engine.dispose();
  }
});
