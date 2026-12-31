import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS, type LayerDataMessage } from "@vgdev/shared";
import { afterEach, expect, it, vi } from "vitest";
import { BuildingLayer, type BuildingSpot } from "../building-layer";
import { createInfoWhite } from "../info-white";
import { InfoColumns } from "./columns";
import { InfoLayerController } from "./controller";
import { InfoDataStore } from "./data-store";
import { lineRibbons } from "./lines";
import { QUALITY_PALETTE } from "./registry";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function world() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  cleanups.push(() => {
    scene.dispose();
    engine.dispose();
  });
  const infoWhite = createInfoWhite(scene);
  const store = new InfoDataStore(scene);
  return { scene, infoWhite, store };
}

function controllerWorld(spots: BuildingSpot[] = []) {
  const base = world();
  const buildings = {
    spots: new Map([["0,0", spots]]),
    spotsVersion: 1,
  };
  const send = vi.fn();
  const controller = new InfoLayerController({
    scene: base.scene,
    store: base.store,
    infoWhite: base.infoWhite,
    send,
    buildings,
  });
  return { ...base, buildings, send, controller };
}

const spot = (origin: string, x: number): BuildingSpot => ({
  origin,
  x,
  z: 10,
  roofY: 20,
});

function data(
  controller: InfoLayerController,
  version: number,
  patch: Partial<LayerDataMessage> = {},
): LayerDataMessage {
  return {
    t: "layer.data",
    worldId: 1,
    requestId: controller.subscription,
    layerId: controller.active!,
    version,
    chunks: [],
    removed: [],
    summary: [version],
    ...patch,
  };
}

const buildingValues = (...values: number[]) =>
  Int32Array.from(values).buffer as ArrayBuffer;

it("subscribes, turns the white world on and drops stale data", () => {
  const { controller, send, infoWhite } = controllerWorld();
  controller.setLayer("debug-ground");
  expect(infoWhite.enabled).toBe(true);
  expect(send).toHaveBeenLastCalledWith({
    t: "layer.subscribe",
    layerId: "debug-ground",
    requestId: controller.subscription,
  });
  controller.receive(data(controller, 2));
  for (const stale of [
    data(controller, 2, { summary: [99] }),
    data(controller, 3, { requestId: controller.subscription - 1 }),
    data(controller, 3, { layerId: "debug-buildings" }),
  ])
    controller.receive(stale);
  expect(controller.summary).toEqual([2]);

  controller.setLayer(undefined);
  expect(infoWhite.enabled).toBe(false);
  expect(send).toHaveBeenLastCalledWith({
    t: "layer.subscribe",
    layerId: "vacant-zones",
    requestId: controller.subscription,
  });
  expect(() => controller.setLayer("core:missing")).toThrow();
});

it("changes values without rebuilding meshes and drops removed buildings", () => {
  const { controller, store, buildings, scene } = controllerWorld([
    spot("1,1", 8),
    spot("5,5", 40),
  ]);
  controller.setLayer("debug-buildings");
  store.claimBuilding("1,1");
  controller.receive(
    data(controller, 1, {
      chunks: [
        { cx: 0, cz: 0, buildings: buildingValues(1, 1, 100, 5, 5, 200) },
      ],
    }),
  );
  controller.update(100);
  const columns = scene.getMeshByName("info-columns") as Mesh;
  expect(columns.thinInstanceCount).toBe(2);
  expect(store.shownBuildingValue("1,1")).toBe(100);

  const meshes = scene.meshes.slice();
  controller.receive(
    data(controller, 2, {
      chunks: [
        { cx: 0, cz: 0, buildings: buildingValues(1, 1, 250, 5, 5, 200) },
      ],
    }),
  );
  controller.update(100);
  expect(scene.meshes).toEqual(meshes);
  expect(store.shownBuildingValue("1,1")).toBe(250);

  // The building at 5,5 was demolished.
  buildings.spots.set("0,0", [spot("1,1", 8)]);
  buildings.spotsVersion++;
  controller.receive(
    data(controller, 3, {
      chunks: [{ cx: 0, cz: 0, buildings: buildingValues(1, 1, 250) }],
    }),
  );
  controller.update(100);
  expect(columns.thinInstanceCount).toBe(1);
  expect(store.buildingValue("5,5")).toBe(0);

  controller.receive(data(controller, 4, { removed: [[0, 0]] }));
  controller.update(100);
  expect(store.shownBuildingValue("1,1")).toBe(0);
  expect(columns.isEnabled()).toBe(false);
});

it("keeps field, columns and lines in place after an origin shift", () => {
  const { controller, scene, store } = controllerWorld([spot("1,1", 8)]);
  const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
  controller.setLayer("debug-ground");
  controller.receive(
    data(controller, 1, {
      chunks: [
        {
          cx: 2,
          cz: 0,
          lines: Float32Array.of(0, 0, 0, 8, 0, 0, 1).buffer as ArrayBuffer,
        },
      ],
    }),
  );
  controller.setOrigin(size, 0);
  expect(scene.getMeshByName("info-lines-2,0")!.position.x).toBe(size);
  expect(scene.getMeshByName("info-columns")!.position.x).toBe(-size);
  expect(store.originX).toBe(size);
});

it("draws ten thousand columns as one mesh and merges them far away", () => {
  const { scene } = world();
  const spots = Array.from({ length: 10_000 }, (_, index) => ({
    origin: String(index),
    x: (index % 100) * 16,
    z: Math.floor(index / 100) * 16,
    roofY: 10,
  }));
  const source = { spots: new Map([["0,0", spots]]), spotsVersion: 1 };
  const columns = new InfoColumns(scene, () => 128);
  columns.setLayer(QUALITY_PALETTE, "sum");
  const meshes = scene.meshes.length;
  columns.update(source, false, true);
  expect(columns.count).toBe(10_000);
  expect(scene.meshes).toHaveLength(meshes);
  columns.update(source, true, true);
  expect(columns.count).toBeLessThan(1_000);
});

it("builds ribbons over the lane height, wider for higher steps", () => {
  const palette = QUALITY_PALETTE.map((color) => Color3.FromHexString(color));
  const { positions, indices } = lineRibbons(
    Float32Array.of(0, 4, 0, 8, 6, 0, 1, 0, 4, 0, 8, 6, 0, 255),
    palette,
  );
  const lift = GAME_CONSTANTS.infoLayers.lineLiftMeters;
  expect(indices).toHaveLength(12);
  expect(positions[1]).toBeCloseTo(4 + lift);
  expect(positions[7]).toBeCloseTo(6 + lift);
  const width = (segment: number) =>
    Math.abs(positions[segment * 12 + 2]! - positions[segment * 12 + 5]!);
  expect(width(1)).toBeGreaterThan(width(0));
  const traffic = lineRibbons(
    Float32Array.of(0, 4, 0, 8, 6, 0, 1),
    palette,
    true,
  );
  expect(Math.abs(traffic.positions[2]! - traffic.positions[5]!)).toBeCloseTo(
    GAME_CONSTANTS.roads.laneWidthPixels * GAME_CONSTANTS.grid.metersPerPixel,
  );
});

it("gives drawn buildings a value slot and frees it on demolition", () => {
  const { scene, store } = world();
  const layer = new BuildingLayer(
    scene,
    0,
    (error) => {
      throw error;
    },
    () => {},
  );
  cleanups.unshift(() => layer.dispose());
  const template = CreateBox("template", {}, scene);
  template.setVerticesData(
    VertexBuffer.ColorKind,
    new Float32Array(template.getTotalVertices() * 4).fill(1),
  );
  const build = Reflect.get(layer, "buildLod2Batch") as (
    ...args: unknown[]
  ) => void;
  const remove = Reflect.get(layer, "removeLod2Batch") as (key: string) => void;
  const instance = {
    assetId: "core:building/test",
    originX: 3,
    originZ: 4,
    width: 2,
    depth: 2,
    rotation: 0,
    baseHeight: 0,
  };
  const prepare = Reflect.get(layer, "prepareLod2") as (
    ...args: unknown[]
  ) => Generator<void, unknown[]>;
  const work = prepare.call(
    layer,
    0,
    0,
    [{ instance }],
    [{ lod2Mesh: template }],
  );
  let step = work.next();
  while (!step.done) step = work.next();
  build.call(layer, "0,0", 0, 0, step.value);
  expect(layer.spots.get("0,0")).toMatchObject([{ origin: "3,4" }]);
  const batch = scene.getMeshByName("building-lod2-0,0") as Mesh;
  const colors = batch.getVerticesData(VertexBuffer.ColorKind)!;
  store.setBuildingValue("3,4", 200);
  expect(store.shownBuildingValue("3,4")).toBe(200);
  expect(scene.getMeshByName("building-lod2-0,0")).toBe(batch);
  expect(batch.getVerticesData(VertexBuffer.ColorKind)).toEqual(colors);

  const version = layer.spotsVersion;
  remove.call(layer, "0,0");
  expect(layer.spots.has("0,0")).toBe(false);
  expect(layer.spotsVersion).toBeGreaterThan(version);
  expect(store.shownBuildingValue("3,4")).toBe(0);
});
