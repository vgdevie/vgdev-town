import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  BuildingMaterials,
  LotPropTemplates,
  loadBuildingMetadata,
  placeLotProps,
  sideDirections,
} from "./building-assets";

export interface BuildingPreviewLayout {
  center: Vector3;
  width: number;
  height: number;
  depth: number;
  silhouetteAspect: () => number;
}

export async function createBuildingPreview(
  scene: Scene,
  assetDirectory: string,
  lod: 0 | 1 | 2 = 0,
): Promise<BuildingPreviewLayout> {
  await import("@babylonjs/loaders/glTF/index.js");
  const selectedLod = `LOD${lod}`;
  const [metadata, container] = await Promise.all([
    loadBuildingMetadata(assetDirectory),
    LoadAssetContainerAsync(`${assetDirectory}/model.glb`, scene, {
      pluginOptions: {
        gltf: {
          extensionOptions: { MSFT_lod: { enabled: false } },
          onParsed:
            lod === 0
              ? undefined
              : ({ json }) => {
                  const gltf = json as {
                    scene: number;
                    scenes: { nodes: number[] }[];
                    nodes: { name?: string }[];
                  };
                  const index = gltf.nodes.findIndex(
                    ({ name }) => name === selectedLod,
                  );
                  if (index < 0)
                    throw new Error(`Building GLB is missing ${selectedLod}.`);
                  // Keep LOD0 for the common framing; only the selected level is visible.
                  gltf.scenes[gltf.scene].nodes.push(index);
                },
        },
      },
    }),
  ]);
  container.addAllToScene();
  const fullRoot = container.transformNodes.find(({ name }) => name === "LOD0");
  const visibleRoot = container.transformNodes.find(
    ({ name }) => name === selectedLod,
  );
  if (!fullRoot || !visibleRoot) {
    throw new Error(
      `Building GLB is missing preview roots LOD0/${selectedLod}.`,
    );
  }
  const materials =
    lod === 0
      ? new BuildingMaterials(scene, assetDirectory, metadata)
      : undefined;
  const meshes = container.meshes.filter(
    (mesh): mesh is AbstractMesh =>
      mesh.getTotalVertices() > 0 && mesh.isDescendantOf(fullRoot),
  );
  if (meshes.length === 0) {
    throw new Error("Building GLB contains no renderable meshes.");
  }
  let minimum = new Vector3(Infinity, Infinity, Infinity);
  let maximum = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const mesh of meshes) {
    mesh.computeWorldMatrix(true);
    const bounds = mesh.getBoundingInfo().boundingBox;
    minimum = Vector3.Minimize(minimum, bounds.minimumWorld);
    maximum = Vector3.Maximize(maximum, bounds.maximumWorld);
    mesh.isPickable = false;
    materials?.assign(mesh);
  }

  if (lod === 0) {
    const root = container.meshes[0];
    root.computeWorldMatrix(true);
    const world = root.getWorldMatrix();
    const metersPerPixel = GAME_CONSTANTS.grid.metersPerPixel;
    placeLotProps(
      new LotPropTemplates(scene),
      metadata,
      ([x, y, z]) =>
        Vector3.TransformCoordinates(
          new Vector3(
            -x * metersPerPixel,
            y * metersPerPixel,
            z * metersPerPixel,
          ),
          world,
        ),
      (heading) => {
        const [dx, dz] = sideDirections[heading];
        const direction = Vector3.TransformNormal(
          new Vector3(-dx, 0, dz),
          world,
        );
        return Math.atan2(direction.x, direction.z);
      },
      null,
      "building-lot",
    );
  } else {
    fullRoot.setEnabled(false);
  }
  const visibleMeshes =
    lod === 0
      ? meshes
      : visibleRoot
          .getChildMeshes()
          .filter((mesh) => mesh.getTotalVertices() > 0);
  if (visibleMeshes.length === 0) {
    throw new Error(`Building GLB has no renderable meshes in ${selectedLod}.`);
  }
  const center = minimum.add(maximum).scale(0.5);
  const hemispheric = new HemisphericLight(
    "building-preview-hemispheric",
    new Vector3(0, 1, 0),
    scene,
  );
  hemispheric.intensity =
    GAME_CONSTANTS.debug.buildingPreviewHemisphericLightIntensity;
  const directional = new DirectionalLight(
    "building-preview-directional",
    new Vector3(-1, -2, 1),
    scene,
  );
  directional.intensity =
    GAME_CONSTANTS.debug.buildingPreviewDirectionalLightIntensity;
  return {
    center,
    width: maximum.x - minimum.x,
    height: maximum.y - minimum.y,
    depth: maximum.z - minimum.z,
    silhouetteAspect: () => {
      const camera = scene.activeCamera;
      if (!camera) throw new Error("Building preview camera is missing.");
      const engine = scene.getEngine();
      const viewport = camera.viewport.toGlobal(
        engine.getRenderWidth(),
        engine.getRenderHeight(),
      );
      let left = Infinity;
      let right = -Infinity;
      let top = Infinity;
      let bottom = -Infinity;
      const point = Vector3.Zero();
      const projected = Vector3.Zero();
      for (const mesh of visibleMeshes) {
        if (
          !mesh.isEnabled() ||
          !mesh.isVisible ||
          mesh.name.startsWith("lot_")
        )
          continue;
        const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
        if (!positions) continue;
        const transform = mesh
          .getWorldMatrix()
          .multiply(scene.getTransformMatrix());
        for (let i = 0; i < positions.length; i += 3) {
          Vector3.FromArrayToRef(positions, i, point);
          Vector3.ProjectToRef(
            point,
            Matrix.IdentityReadOnly,
            transform,
            viewport,
            projected,
          );
          left = Math.min(left, projected.x);
          right = Math.max(right, projected.x);
          top = Math.min(top, projected.y);
          bottom = Math.max(bottom, projected.y);
        }
      }
      if (!(right > left && bottom > top)) {
        throw new Error("Building preview has no measurable silhouette.");
      }
      return (right - left) / (bottom - top);
    },
  };
}
