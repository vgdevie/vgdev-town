import { Material } from "@babylonjs/core/Materials/material.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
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
      const assetId = "core:building/senior_school_c49";
      let placed: () => void;
      let rejectPlacement: (error: Error) => void;
      let expectedCount = 1;
      let lotBillboards: readonly NatureBillboardInstance[] = [];
      const buildings = new BuildingLayer(
        scene,
        0,
        (error: Error) => rejectPlacement(error),
        (key: string, entries: readonly NatureBillboardInstance[]) => {
          if (key === "0,0") lotBillboards = entries;
          meshes.setLotBillboards(key, entries);
        },
        (count: number) => {
          if (count === expectedCount) placed();
        },
      );
      buildings.setViewHeight(height, canvas.height, undefined, undefined, 1);
      const place = () =>
        new Promise<void>((resolve, reject) => {
          placed = resolve;
          rejectPlacement = reject;
          buildings.setChunk(0, 0, [
            {
              assetId,
              originX: 6,
              originZ: 5,
              width: 3,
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
      engine.runRenderLoop(() => {
        buildings.update(Infinity);
        meshes.updateNature(Infinity);
        scene.render();
      });
      try {
        await place();
        const batch = scene.getMeshByName(meshName);
        if (!batch?.isEnabled()) throw new Error("Missing active lot batch.");
        const placedLod1 = scene.getTransformNodeByName("building-6,5-LOD1");
        const placedLod0 = scene.getTransformNodeByName("building-6,5-LOD0");
        const closeVehicleRoot = scene.getTransformNodeByName(
          "building-6,5-vehicles-0",
        );
        const vehicleBatchName = "building-chunk-0,0-vehicles-1";
        const vehicleBatchRoot = scene.getTransformNodeByName(vehicleBatchName);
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
        const loaded = await loadedAssets.get(assetId);
        const templateLod1 = loaded?.container.transformNodes.find(
          (node) => node.name === "LOD1",
        );
        if (
          !placedLod1 ||
          !placedLod0 ||
          !closeVehicleRoot ||
          !vehicleBatchRoot ||
          !templateLod1
        ) {
          throw new Error("Missing placed building or vehicle batch.");
        }
        const placedLod1Meshes = placedLod1
          .getChildMeshes(false)
          .filter((mesh) => mesh.getTotalIndices() > 0);
        const closeVehicleMeshes = closeVehicleRoot
          .getChildMeshes(false)
          .filter((mesh) => mesh.getTotalIndices() > 0);
        const vehicleBatchMeshes = vehicleBatchRoot
          ?.getChildMeshes(false)
          .filter((mesh) => mesh.getTotalIndices() > 0);
        if (!vehicleBatchMeshes || vehicleBatchMeshes.length === 0) {
          throw new Error("Missing chunk-batched parked vehicles.");
        }
        const thinCount = (mesh: AbstractMesh) =>
          Number(Reflect.get(mesh, "thinInstanceCount") ?? 0);
        const vehicleMatrices = (meshes: AbstractMesh[]) =>
          meshes
            .flatMap((mesh) => {
              const count = thinCount(mesh);
              const storage = Reflect.get(mesh, "_thinInstanceDataStorage") as {
                matrixData?: Float32Array;
              };
              const matrices = storage.matrixData;
              if (!matrices) throw new Error("Missing thin-instance matrices.");
              return Array.from({ length: count }, (_, index) =>
                Array.from(matrices.slice(index * 16, (index + 1) * 16)),
              );
            })
            // Far rectangles are scaled to each footprint; compare pose only.
            .map((matrix) => {
              for (const row of [0, 8]) {
                const length = Math.hypot(...matrix.slice(row, row + 3));
                for (let i = row; i < row + 3; i++) matrix[i]! /= length;
              }
              return matrix.map((value) => Math.round(value * 10000));
            })
            .sort((a, b) => a[12]! - b[12]! || a[14]! - b[14]!);
        const closeVehicleTransforms = (meshes: AbstractMesh[]) =>
          meshes
            .map((mesh) => {
              mesh.computeWorldMatrix(true);
              return Array.from(mesh.getWorldMatrix().asArray(), (value) =>
                Math.round(value * 10000),
              );
            })
            .sort((a, b) => a[12]! - b[12]! || a[14]! - b[14]!);
        const initialVehicleMatrices = vehicleMatrices(vehicleBatchMeshes);
        const closeVehicleMatrices = closeVehicleTransforms(closeVehicleMeshes);
        const originShiftX = Math.round(-grid.metersPerChunkEdge * 10000);
        const originShiftZ = Math.round(grid.metersPerChunkEdge * 10000);
        const totalThinVehicles = vehicleBatchMeshes.reduce(
          (sum, mesh) => sum + thinCount(mesh),
          0,
        );
        buildings.setOrigin(grid.metersPerChunkEdge, -grid.metersPerChunkEdge);
        const shiftedVehicleMatrices = vehicleMatrices(vehicleBatchMeshes);
        const originShiftMatches =
          shiftedVehicleMatrices.length === initialVehicleMatrices.length &&
          shiftedVehicleMatrices.every(
            (matrix, index) =>
              matrix[12] ===
                initialVehicleMatrices[index]![12]! + originShiftX &&
              matrix[14] === initialVehicleMatrices[index]![14]! + originShiftZ,
          );
        const originShiftSample = {
          before: initialVehicleMatrices[0]?.slice(12, 15),
          after: shiftedVehicleMatrices[0]?.slice(12, 15),
          expected: [originShiftX, 0, originShiftZ],
        };
        buildings.setOrigin(0, 0);
        const restoredVehicleMatrices = vehicleMatrices(vehicleBatchMeshes);
        const templateLod1Meshes = templateLod1
          .getChildMeshes()
          .filter((mesh) => mesh.getTotalIndices() > 0);
        const roof = templateLod1Meshes.find(
          (mesh) => mesh.name === "LOD1-surfaces",
        );
        if (!roof?.material) throw new Error("Missing LOD1 surfaces.");
        const lod1SurfacesBlend = Boolean(
          roof.material.needAlphaBlendingForMesh(roof),
        );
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
        const boundBuffers = () =>
          vehicleBatchMeshes.map((mesh: AbstractMesh) =>
            (mesh as Mesh).getVertexBuffer("world0")?.getBuffer(),
          );
        const originalBuffers = boundBuffers();
        expectedCount = 3;
        await new Promise<void>((resolve, reject) => {
          placed = resolve;
          rejectPlacement = reject;
          buildings.setChunk(
            1,
            0,
            [side, side + 6].map((originX) => ({
              assetId,
              originX,
              originZ: 5,
              width: 3,
              depth: 3,
              rotation: 1,
              baseHeight: 0,
            })),
          );
        });
        await draw();
        const neighborKeepsBuffers = boundBuffers().every(
          (buffer, index) => buffer && buffer === originalBuffers[index],
        );
        buildings.removeChunk(1, 0);
        await draw();
        const removalKeepsBuffers = boundBuffers().every(
          (buffer, index) => buffer && buffer === originalBuffers[index],
        );
        expectedCount = 1;
        const drawRanges = batch.subMeshes.length;
        buildings.setChunk(0, 0, []);
        const removed = batch.isDisposed() && !scene.getMeshByName(meshName);
        const vehicleBatchRemoved =
          vehicleBatchRoot.isDisposed() &&
          !scene.getTransformNodeByName(vehicleBatchName);
        await place();
        const rebuiltVehicleRoot =
          scene.getTransformNodeByName(vehicleBatchName);
        const rebuiltVehicleMeshes =
          rebuiltVehicleRoot?.getChildMeshes(false) ?? [];
        const replaced = await draw();
        const farHeight = grid.metersPerSimulationRegionEdge;
        const setHeight = (viewHeight: number) => {
          camera.orthoTop = viewHeight / 2;
          camera.orthoBottom = -camera.orthoTop;
          camera.orthoRight = (viewHeight * canvas.width) / canvas.height / 2;
          camera.orthoLeft = -camera.orthoRight;
          buildings.setViewHeight(
            viewHeight,
            canvas.height,
            undefined,
            undefined,
            1,
          );
        };
        setHeight(farHeight);
        const lod2 = scene.getMeshByName("building-lod2-0,0");
        if (!lod2) throw new Error("Missing building LOD2 batch.");
        const positions = lod2.getVerticesData("position");
        const normals = lod2.getVerticesData("normal");
        const indices = lod2.getIndices();
        if (!positions || !normals || !indices)
          throw new Error("Missing building LOD2 geometry.");
        let lod2TopTriangles = 0;
        let lod2InvertedTopTriangles = 0;
        for (let i = 0; i < indices.length; i += 3) {
          const a = indices[i] * 3;
          if (normals[a + 1] < 0.9) continue;
          const b = indices[i + 1] * 3;
          const c = indices[i + 2] * 3;
          const crossY =
            (positions[b + 2] - positions[a + 2]) *
              (positions[c] - positions[a]) -
            (positions[b] - positions[a]) *
              (positions[c + 2] - positions[a + 2]);
          if (Math.abs(crossY) < 1e-8) continue;
          lod2TopTriangles++;
          if (crossY < 0) lod2InvertedTopTriangles++;
        }
        const farWithBuilding = await draw();
        const { minimumWorld, maximumWorld } =
          lod2.getBoundingInfo().boundingBox;
        const lod2Bounds = [
          minimumWorld.x,
          minimumWorld.z,
          maximumWorld.x,
          maximumWorld.z,
        ];
        const lod2Rendered = scene
          .getActiveMeshes()
          .data.slice(0, scene.getActiveMeshes().length)
          .includes(lod2);
        lod2.isVisible = false;
        const farWithoutBuilding = await draw();
        lod2.isVisible = true;
        setHeight(height);
        meshes.setLotBillboards("0,0", [
          ...lotBillboards,
          {
            prop: "core:prop/shipping_container_red",
            x: grid.metersPerChunkEdge * 0.65,
            y: 0,
            z: grid.metersPerChunkEdge * 0.65,
            scale: 2,
            tint: [1, 1, 1],
            groundCover: false,
            sizeBand: 32,
          },
        ]);
        const mixedDrawRanges = scene.getMeshByName(meshName)?.subMeshes.length;
        return {
          withLot,
          withoutLot,
          replaced,
          withBlender: await draw(),
          lod2Rendered,
          lod2Orientation:
            lod2.material?.sideOrientation ?? (lod2 as Mesh).sideOrientation,
          lod2Culling: lod2.material?.backFaceCulling,
          lod1SurfacesBlend,
          lod2TopTriangles,
          lod2InvertedTopTriangles,
          lod2Bounds,
          farBuildingVisible: farWithBuilding !== farWithoutBuilding,
          drawRanges,
          mixedDrawRanges,
          closeVehicleCount: closeVehicleMeshes.length,
          vehicleBatchCount: vehicleBatchMeshes.length,
          totalThinVehicles,
          closeVehicleMatrices,
          initialVehicleMatrices,
          shiftedVehicleMatrices,
          originShiftMatches,
          originShiftSample,
          restoredVehicleMatrices,
          rebuiltVehicleMatrices: vehicleMatrices(rebuiltVehicleMeshes),
          hasPerBuildingFarVehicleGroup: Boolean(
            scene.getTransformNodeByName("building-6,5-vehicles-1"),
          ),
          vehicleBatchRemoved,
          neighborKeepsBuffers,
          removalKeepsBuffers,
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
  expect(result.lod1SurfacesBlend).toBe(false);
  expect(result.lod2TopTriangles).toBeGreaterThan(0);
  expect(result.lod2InvertedTopTriangles).toBe(0);
  // The imported GLB roofs have positive crossY. A default Babylon mesh
  // culls those roofs even when all triangle indices are correct.
  expect(result.lod2Culling).toBe(true);
  expect(result.lod2Orientation).toBe(Material.ClockWiseSideOrientation);
  expect(result.lod2Rendered).toBe(true);
  expect(result.lod2Bounds).toEqual(
    [6, 5, 9, 8].map((tile) => tile * GAME_CONSTANTS.grid.metersPerTile),
  );
  expect(result.farBuildingVisible).toBe(true);
  expect(result.closeVehicleCount).toBeGreaterThan(0);
  expect(result.vehicleBatchCount).toBe(1);
  expect(result.totalThinVehicles).toBe(result.closeVehicleCount);
  expect(result.initialVehicleMatrices).toEqual(result.closeVehicleMatrices);
  expect(
    result.originShiftMatches,
    JSON.stringify(result.originShiftSample),
  ).toBe(true);
  expect(result.restoredVehicleMatrices).toEqual(result.initialVehicleMatrices);
  expect(result.rebuiltVehicleMatrices).toEqual(result.initialVehicleMatrices);
  expect(result.hasPerBuildingFarVehicleGroup).toBe(false);
  expect(result.vehicleBatchRemoved).toBe(true);
  expect(result.neighborKeepsBuffers).toBe(true);
  expect(result.removalKeepsBuffers).toBe(true);
  expect(result.lod1MeshCount).toBeLessThanOrEqual(2);
  expect(result.lod1MaterialCount).toBeLessThanOrEqual(2);
  expect(result.sharesTemplateGeometry).toBe(true);
  expect(result.usesTemplateInstances).toBe(true);
  expect(result.farProps.length).toBeGreaterThan(0);
  expect(result.farProps).toEqual(result.closeProps);
  expect(result.removed).toBe(true);
  expect(result.withLot).not.toBe(result.withoutLot);
  expect(result.replaced).toBe(result.withLot);
  expect(result.mixedDrawRanges).toBe(1);
  expect(result.withBlender).not.toBe(result.replaced);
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
