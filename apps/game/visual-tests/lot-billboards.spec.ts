import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { expect, test } from "@playwright/test";
import { GAME_CONSTANTS } from "../../../packages/shared/constants";
import type { NatureBillboardInstance } from "../src/render/nature-billboards";
import { openSourceHarness } from "./source-harness";

test("far lot silhouettes keep their pivots and return after replacement @buildings", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await openSourceHarness(page);
  const result = await page.evaluate(
    async ({ grid, terrain }) => {
      const [
        { createRenderer },
        { createGameScene },
        { createCamera },
        { ChunkMeshSet },
        { BuildingLayer },
        { buildTerrainGeometry },
        { buildWaterGeometry },
        { loadTerrainArt },
      ] = await Promise.all(
        [
          "/src/render/engine.ts",
          "/src/render/scene.ts",
          "/src/camera/camera-controller.ts",
          "/src/streaming/chunk-meshes.ts",
          "/src/render/building-layer.ts",
          "/src/streaming/terrain-geometry.ts",
          "/src/streaming/water-geometry.ts",
          "/src/render/terrain-material.ts",
        ].map((url) => import(url)),
      );
      const canvas = document.createElement("canvas");
      canvas.width = 800;
      canvas.height = 600;
      document.body.append(canvas);
      const { engine } = await createRenderer(canvas, {
        backend: "webgl2",
        msaa: false,
        shaderPrecision: "high",
      });
      const { scene, ground } = createGameScene(engine, grid.tilesPerChunkEdge);
      const camera = createCamera("far", scene, canvas);
      camera.target.set(
        grid.metersPerChunkEdge / 2,
        0,
        grid.metersPerChunkEdge / 2,
      );
      const height = grid.metersPerChunkEdge * 2;
      camera.orthoTop = height / 2;
      camera.orthoBottom = -height / 2;
      camera.orthoRight = (height * canvas.width) / canvas.height / 2;
      camera.orthoLeft = -camera.orthoRight;
      scene.activeCamera = camera;

      const meshes = new ChunkMeshSet(
        scene,
        ground,
        await loadTerrainArt(),
        undefined,
        0n,
        0,
      );
      const side = grid.tilesPerChunkEdge;
      const geometry = buildTerrainGeometry(
        new Int16Array(side ** 2 * terrain.cornersPerTile),
        new Uint8Array(side ** 2),
        0,
        0,
        () => undefined,
        () => undefined,
      );
      meshes.set(
        0,
        0,
        geometry,
        buildWaterGeometry(geometry, new Int32Array(), 0, 0, {
          minX: 0,
          minZ: 0,
          maxX: side - 1,
          maxZ: side - 1,
        }),
      );
      meshes.setTreeLodViewHeight(height, canvas.height);
      meshes.setBordersVisible(false);
      let placed: () => void;
      let rejectPlacement: (error: Error) => void;
      const buildings = new BuildingLayer(
        scene,
        0,
        (error: Error) => rejectPlacement(error),
        (key: string, entries: readonly NatureBillboardInstance[]) =>
          meshes.setLotBillboards(key, entries),
        (count: number) => {
          if (count === 1) placed();
        },
      );
      buildings.setViewHeight(height, canvas.height);
      const place = () =>
        new Promise<void>((resolve, reject) => {
          placed = resolve;
          rejectPlacement = reject;
          buildings.setChunk(0, 0, [
            {
              assetId: "core:building/school_5x3",
              originX: 6,
              originZ: 5,
              width: 5,
              depth: 3,
              rotation: 1,
              baseHeight: 0,
            },
          ]);
        });
      const draw = async () => {
        await scene.whenReadyAsync();
        scene.render();
        return canvas.toDataURL().split(",")[1];
      };
      const meshName = "nature-billboards-0,0";
      engine.runRenderLoop(() => scene.render());
      try {
        await place();
        const batch = scene.getMeshByName(meshName);
        if (!batch?.isEnabled()) throw new Error("Missing active lot batch.");
        const placedLod1 = scene.getTransformNodeByName("building-6,5-LOD1");
        const placedLod0 = scene.getTransformNodeByName("building-6,5-LOD0");
        const loadedAssets = Reflect.get(buildings, "assets") as Map<
          string,
          Promise<{
            container: {
              transformNodes: {
                name: string;
                getChildMeshes: () => AbstractMesh[];
              }[];
            };
          }>
        >;
        const loaded = await loadedAssets.get("core:building/school_5x3");
        const templateLod1 = loaded?.container.transformNodes.find(
          (node) => node.name === "LOD1",
        );
        if (!placedLod1 || !templateLod1) {
          throw new Error("Missing placed or template LOD1 building.");
        }
        const placedLod1Meshes = placedLod1
          .getChildMeshes(false)
          .filter((mesh) => mesh.getTotalIndices() > 0);
        const templateLod1Meshes = templateLod1
          .getChildMeshes()
          .filter((mesh) => mesh.getTotalIndices() > 0);
        const sharesTemplateGeometry =
          placedLod1Meshes.length === templateLod1Meshes.length &&
          placedLod1Meshes.every(
            (mesh, index) =>
              mesh.geometry === templateLod1Meshes[index].geometry,
          );
        const usesTemplateInstances = placedLod1Meshes.every(
          (mesh) => mesh.getClassName() === "InstancedMesh",
        );
        const round = (point: number[]) =>
          point.map((value) => Math.round(value * 10000)).join(",");
        const closeProps = scene
          .getTransformNodeByName("building-6,5-props-0")
          .getChildMeshes()
          .map((mesh: AbstractMesh) => {
            mesh.computeWorldMatrix(true);
            return round(mesh.absolutePosition.asArray());
          })
          .sort();
        const pivots: number[] = Array.from(batch.getVerticesData("position"));
        const farProps = [];
        for (let i = 0; i < pivots.length; i += 9)
          farProps.push(round(pivots.slice(i, i + 3)));
        const withLot = await draw();
        batch.setEnabled(false);
        const withoutLot = await draw();
        const drawRanges = batch.subMeshes.length;
        buildings.setChunk(0, 0, []);
        const removed = batch.isDisposed() && !scene.getMeshByName(meshName);
        await place();
        return {
          withLot,
          withoutLot,
          replaced: await draw(),
          drawRanges,
          displaysLod1: placedLod1.isEnabled() && !placedLod0.isEnabled(),
          lod1MeshCount: placedLod1Meshes.length,
          lod1MaterialCount: new Set(
            placedLod1Meshes.map((mesh) => mesh.material),
          ).size,
          sharesTemplateGeometry,
          usesTemplateInstances,
          removed,
          farProps: farProps.sort(),
          closeProps,
        };
      } finally {
        engine.stopRenderLoop();
        buildings.dispose();
        meshes.dispose();
        scene.dispose();
        engine.dispose();
      }
    },
    { grid: GAME_CONSTANTS.grid, terrain: GAME_CONSTANTS.terrain },
  );
  expect(result.drawRanges).toBe(1);
  expect(result.displaysLod1).toBe(true);
  expect(result.lod1MeshCount).toBeLessThanOrEqual(2);
  expect(result.lod1MaterialCount).toBeLessThanOrEqual(2);
  expect(result.sharesTemplateGeometry).toBe(true);
  expect(result.usesTemplateInstances).toBe(true);
  expect(result.farProps.length).toBeGreaterThan(0);
  expect(result.farProps).toEqual(result.closeProps);
  expect(result.removed).toBe(true);
  expect(result.withLot).not.toBe(result.withoutLot);
  expect(result.replaced).toBe(result.withLot);
  expect(errors).toEqual([]);
  await testInfo.attach("far-school-and-lot", {
    body: Buffer.from(result.withLot, "base64"),
    contentType: "image/png",
  });
  await testInfo.attach("far-school-without-lot-silhouettes", {
    body: Buffer.from(result.withoutLot, "base64"),
    contentType: "image/png",
  });
});
