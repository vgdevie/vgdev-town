import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { expect, it } from "vitest";
import { PROP_CATALOG } from "../../../../assets/props/catalog.mts";
import {
  LotPropTemplates,
  isBuildingMetadata,
  mergeLod1MeshGroups,
  placeLotProps,
  validateLod1MaterialBudget,
} from "./building-assets";
import type { PlacedBuildingInstance } from "../streaming/chunk-buildings";
import { BuildingLayer, buildingLod } from "./building-layer";
import { buildingLodBlend } from "./building-lod-dither";

it("keeps parked-vehicle instance bindings independent across chunks and removal", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const layer = new BuildingLayer(
    scene,
    0,
    (error) => {
      throw error;
    },
    () => {},
  );
  const instance: PlacedBuildingInstance = {
    assetId: "core:building/test_parking_lot",
    originX: 0,
    originZ: 0,
    width: 5,
    depth: 3,
    rotation: 0,
    baseHeight: 0,
  };
  const placement = {
    instance,
    model: "car_a",
    position: Vector3.Zero(),
    rotationY: 0,
    parkingIndex: 0,
  };
  const rebuild = Reflect.get(layer, "rebuildLotVehicleBatch") as (
    key: string,
    placements: readonly (typeof placement)[],
  ) => void;
  const batchMesh = (key: string) => {
    const mesh = scene.getMeshByName(`building-chunk-${key}-vehicle-car_a`);
    if (!(mesh instanceof Mesh)) throw new Error("Missing parked-car batch.");
    return mesh;
  };
  try {
    rebuild.call(layer, "0,0", [placement, { ...placement, parkingIndex: 1 }]);
    const first = batchMesh("0,0");
    const firstBuffer = first.getVertexBuffer("world0")?.getBuffer();
    expect(firstBuffer).toBeTruthy();

    rebuild.call(layer, "1,0", [
      {
        ...placement,
        instance: {
          ...instance,
          originX: GAME_CONSTANTS.grid.tilesPerChunkEdge,
        },
      },
    ]);
    const second = batchMesh("1,0");
    expect(second.geometry).not.toBe(first.geometry);
    expect(first.getVertexBuffer("world0")?.getBuffer()).toBe(firstBuffer);
    expect(second.getVertexBuffer("world0")?.getBuffer()).not.toBe(firstBuffer);
    expect(first.thinInstanceCount).toBe(2);
    expect(second.thinInstanceCount).toBe(1);
    expect(first.material).toBe(second.material);

    layer.removeChunk(1, 0);
    expect(second.isDisposed()).toBe(true);
    expect(first.isDisposed()).toBe(false);
    expect(first.getVertexBuffer("world0")?.getBuffer()).toBe(firstBuffer);
    layer.setOrigin(GAME_CONSTANTS.grid.metersPerChunkEdge, 0);
    expect(first.getVertexBuffer("world0")?.getBuffer()).toBe(firstBuffer);
    layer.removeChunk(0, 0);
    expect(first.isDisposed()).toBe(true);
    expect(scene.getMeshByName(first.name)).toBeNull();
  } finally {
    layer.dispose();
    scene.dispose();
    engine.dispose();
  }
});

it("switches between detailed and simplified LOD with hysteresis", () => {
  const { lodViewHeightMeters, lodHysteresisFraction } =
    GAME_CONSTANTS.building;
  const release = lodViewHeightMeters * (1 - lodHysteresisFraction);
  expect(buildingLod(lodViewHeightMeters - 1, 0)).toBe(0);
  expect(buildingLod(lodViewHeightMeters, 0)).toBe(1);
  expect(buildingLod(release, 1)).toBe(1);
  expect(buildingLod(release - 1, 1)).toBe(0);
  expect(buildingLod(lodViewHeightMeters * 100, 1)).toBe(1);
  expect(buildingLod(100, 0, 80)).toBe(1);
  expect(buildingLod(100, 1, 200)).toBe(0);
});

it("blends LODs across the hysteresis band in either zoom direction", () => {
  const threshold = GAME_CONSTANTS.building.lodViewHeightMeters;
  const start = threshold * (1 - GAME_CONSTANTS.building.lodHysteresisFraction);
  expect(buildingLodBlend(start - 1, threshold)).toBe(0);
  expect(buildingLodBlend(start, threshold)).toBe(0);
  expect(buildingLodBlend((start + threshold) / 2, threshold)).toBeCloseTo(0.5);
  expect(buildingLodBlend(threshold, threshold)).toBe(1);
  expect(buildingLodBlend(threshold + 1, threshold)).toBe(1);
});

it("renders both building levels only within the dither band", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const layer = new BuildingLayer(
    scene,
    0,
    (error) => {
      throw error;
    },
    () => {},
  );
  const levels = [
    new TransformNode("near", scene),
    new TransformNode("far", scene),
  ];
  const node = {
    anchor: new TransformNode("building", scene),
    levels,
    props: [
      new TransformNode("props0", scene),
      new TransformNode("props1", scene),
    ],
    propMeshes: [[], []],
    propSizeBands: [],
    vehicles: new TransformNode("vehicles", scene),
    casters: [[], []],
  };
  const chunks: Map<string, unknown[]> = Reflect.get(layer, "chunks");
  chunks.set("0,0", [node]);
  const updateLod: (node: unknown) => void = Reflect.get(layer, "updateLod");
  updateLod.call(layer, node);
  const threshold = GAME_CONSTANTS.building.lodViewHeightMeters;
  const start = threshold * (1 - GAME_CONSTANTS.building.lodHysteresisFraction);
  try {
    layer.setViewHeight(start, 600);
    expect(levels.map((level) => level.isEnabled())).toEqual([true, false]);
    layer.setViewHeight((start + threshold) / 2, 600);
    expect(levels.map((level) => level.isEnabled())).toEqual([true, true]);
    layer.setViewHeight(threshold, 600);
    expect(levels.map((level) => level.isEnabled())).toEqual([false, true]);
    layer.setViewHeight((start + threshold) / 2, 600);
    expect(levels.map((level) => level.isEnabled())).toEqual([true, true]);
    layer.setViewHeight(start, 600);
    expect(levels.map((level) => level.isEnabled())).toEqual([true, false]);
  } finally {
    layer.dispose();
    scene.dispose();
    engine.dispose();
  }
});

it("simplifies lot trees and parked cars without moving their origins", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const fullTemplates = new LotPropTemplates(scene);
  const simpleTemplates = new LotPropTemplates(scene, true);
  try {
    const place = (templates: LotPropTemplates) =>
      placeLotProps(
        templates,
        {
          trees: [{ id: "tree", pos_px: [2, 1, 3] }],
          vehicles: [{ model: "car_a", pos_px: [4, 1, 6], heading: "e" }],
        },
        (point) => Vector3.FromArray(point),
        () => Math.PI / 2,
        null,
        "lot",
      );
    const full = place(fullTemplates);
    const simple = place(simpleTemplates);
    expect(simple).toHaveLength(full.length);
    for (const [index, mesh] of simple.entries()) {
      expect(mesh.getTotalIndices()).toBeLessThan(
        full[index].getTotalIndices(),
      );
      expect(mesh.position.asArray()).toEqual(full[index].position.asArray());
      expect(mesh.rotation.asArray()).toEqual(full[index].rotation.asArray());
    }
  } finally {
    fullTemplates.dispose();
    simpleTemplates.dispose();
    scene.dispose();
    engine.dispose();
  }
});

it("renders each catalog prop with fewer triangles in LOD1 at the same placement", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const full = new LotPropTemplates(scene);
  const simple = new LotPropTemplates(scene, true);
  const cellMeters =
    GAME_CONSTANTS.grid.metersPerTile / GAME_CONSTANTS.building.lotCellsPerTile;
  try {
    const [detail, simplified] = [full, simple].map((templates) =>
      placeLotProps(
        templates,
        {
          props: PROP_CATALOG.map(({ id }, index) => ({
            asset: id,
            id,
            pos_px: [index * 30, 0, index * 30],
            heading: "e",
          })),
        },
        Vector3.FromArray,
        (heading) => (heading === "e" ? Math.PI / 2 : 0),
        null,
        "catalog",
      ),
    );
    for (const [index, prop] of PROP_CATALOG.entries()) {
      const detailed = detail[index];
      const coarse = simplified[index];
      expect(detailed.material?.getActiveTextures(), prop.id).toHaveLength(
        prop.category === "tree" ? 1 : 0,
      );
      expect(coarse.material?.getActiveTextures(), prop.id).toHaveLength(0);
      expect(coarse.getTotalIndices(), prop.id).toBeGreaterThan(0);
      expect(coarse.getTotalIndices(), prop.id).toBeLessThan(
        detailed.getTotalIndices(),
      );
      const [width, depth] = prop.footprint;
      for (const mesh of [detailed, coarse]) {
        expect(mesh.isEnabled(), prop.id).toBe(true);
        expect(mesh.position.asArray(), prop.id).toEqual([
          index * 30,
          0,
          index * 30,
        ]);
        expect(mesh.rotation.y, prop.id).toBe(Math.PI / 2);
        mesh.computeWorldMatrix(true);
        const bounds = mesh.getBoundingInfo().boundingBox;
        const { minimumWorld: min, maximumWorld: max } = bounds;
        expect(
          Math.max(mesh.position.x - min.x, max.x - mesh.position.x),
          prop.id,
        ).toBeLessThanOrEqual((depth * cellMeters) / 2);
        expect(
          Math.max(mesh.position.z - min.z, max.z - mesh.position.z),
          prop.id,
        ).toBeLessThanOrEqual((width * cellMeters) / 2);
        expect(Math.abs(min.y), prop.id).toBeLessThan(
          0.2 * GAME_CONSTANTS.grid.metersPerPixel,
        );
      }
    }
    const cloned = full.createProp("extra", PROP_CATALOG[0].id, null);
    expect(cloned.geometry).toBe(detail[0].geometry);
  } finally {
    full.dispose();
    simple.dispose();
    scene.dispose();
    engine.dispose();
  }
});

it("merges LOD1 into two shared-material meshes and reuses their geometry", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const root = new TransformNode("LOD1", scene);
  const facade = new StandardMaterial("facade", scene);
  const flat = new StandardMaterial("flat", scene);
  const source = [
    MeshBuilder.CreateBox("mass_west_walls", {}, scene),
    MeshBuilder.CreateBox("mass_east_plinth", {}, scene),
    MeshBuilder.CreateBox("mass_main_roof", {}, scene),
    MeshBuilder.CreateBox("lot_grass", {}, scene),
  ];
  for (const mesh of source) mesh.parent = root;
  try {
    const result = mergeLod1MeshGroups(
      root,
      source.slice(0, 2),
      source.slice(2),
      facade,
      flat,
    );
    validateLod1MaterialBudget(result);
    expect(result).toHaveLength(2);
    expect(new Set(result.map((mesh) => mesh.material)).size).toBe(2);
    expect(result.every((mesh) => mesh.subMeshes.length === 1)).toBe(true);
    expect(result.every((mesh) => !scene.meshes.includes(mesh))).toBe(true);

    const flatInstance = result[1].createInstance("placed-flat");
    flatInstance.parent = root;
    expect(flatInstance.getClassName()).toBe("InstancedMesh");
    expect(flatInstance.geometry).toBe(result[1].geometry);
  } finally {
    root.dispose(false, false);
    facade.dispose();
    flat.dispose();
    scene.dispose();
    engine.dispose();
  }
});

it("rejects an LOD1 template that exceeds the material budget", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const material = new StandardMaterial("material", scene);
  const meshes = [
    MeshBuilder.CreateBox("one", {}, scene),
    MeshBuilder.CreateBox("two", {}, scene),
    MeshBuilder.CreateBox("three", {}, scene),
  ];
  for (const mesh of meshes) mesh.material = material;
  try {
    expect(() => validateLod1MaterialBudget(meshes)).toThrow(
      "Building LOD1 exceeds its two-material budget",
    );
  } finally {
    for (const mesh of meshes) mesh.dispose();
    material.dispose();
    scene.dispose();
    engine.dispose();
  }
});

it("rejects malformed or unknown catalog prop metadata", () => {
  const metadata = { roofColors: {}, detailColor: [100, 100, 100] };
  const prop = {
    id: "bench",
    asset: "core:prop/bench_wood",
    pos_px: [4, 1, 4],
    heading: "e",
  };
  expect(isBuildingMetadata({ ...metadata, props: [prop] })).toBe(true);
  for (const invalid of [
    null,
    { ...prop, asset: "core:prop/missing" },
    { ...prop, heading: "toString" },
  ]) {
    expect(isBuildingMetadata({ ...metadata, props: [invalid] })).toBe(false);
  }
});
