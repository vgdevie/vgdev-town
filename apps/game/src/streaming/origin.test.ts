import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { expect, it, vi } from "vitest";
import { shiftedOrigin } from "./chunk-plan";
import { ChunkMeshSet } from "./chunk-meshes";
import { buildTerrainGeometry } from "./terrain-geometry";
import { buildWaterGeometry } from "./water-geometry";
import { TerrainShadows } from "../render/terrain-shadows";
import {
  buildRoadGeometry,
  type RoadRenderPlacement,
  type RoadRenderSeam,
} from "./road-geometry";
import { buildBridgeGeometry } from "./bridge-geometry";

function natureMeshes(scene: Scene, lod: boolean): Mesh[] {
  return scene.meshes.filter(
    (mesh): mesh is Mesh =>
      mesh instanceof Mesh &&
      mesh.name.endsWith("-0,0") &&
      mesh.name.startsWith("nature-") &&
      !mesh.name.startsWith("nature-billboards-") &&
      mesh.name.startsWith("nature-lod-") === lod,
  );
}

function natureInstanceCount(scene: Scene): number {
  return natureMeshes(scene, false).reduce(
    (sum, mesh) => sum + mesh.thinInstanceCount,
    0,
  );
}

function isGroundCover(mesh: Mesh): boolean {
  return /^nature-(lod-)?(grass|flower)_/.test(mesh.name);
}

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

it("keeps cleared vegetation hidden across rebuilds, density changes and reload", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const pixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
  const art = {
    palette: new Uint8Array(GAME_CONSTANTS.palette.coreColorCount * 4).fill(
      255,
    ),
    textureIndices: Array.from(
      { length: GAME_CONSTANTS.terrain.displaySurfaceSnow + 1 },
      () => new Uint8Array(pixels * pixels),
    ),
  };
  const meshes = new ChunkMeshSet(scene, new Mesh("template", scene), art);
  const terrain = buildTerrainGeometry(
    new Int16Array(side * side * GAME_CONSTANTS.terrain.cornersPerTile),
    new Uint8Array(side * side),
    0,
    0,
    () => undefined,
    () => undefined,
  );
  const water = buildWaterGeometry(terrain, new Int32Array(), 0, 0, {
    minX: 0,
    minZ: 0,
    maxX: side - 1,
    maxZ: side - 1,
  });
  try {
    meshes.set(0, 0, terrain, water, undefined, true);
    meshes.updateNature(0);
    expect(meshes.naturePending).toBe(1);
    meshes.remove(0, 0);
    expect(meshes.naturePending).toBe(0);
    meshes.set(0, 0, terrain, water, undefined, true);
    meshes.updateNature(Infinity);
    expect(meshes.naturePending).toBe(0);
    const original = natureMeshes(scene, false)[0];
    if (!original) throw new Error("Missing nature props.");
    expect(original.thinInstanceCount).toBeGreaterThan(0);
    const first = original.thinInstanceGetWorldMatrices()[0].getTranslation();
    const tileX = Math.floor(first.x / GAME_CONSTANTS.grid.metersPerTile);
    const tileZ = Math.floor(first.z / GAME_CONSTANTS.grid.metersPerTile);
    const tileIndex = tileZ * side + tileX;
    const originalCount = natureInstanceCount(scene);
    terrain.vegetationSuppression[Math.floor(tileIndex / 8)] |=
      1 << (tileIndex % 8);
    meshes.set(0, 0, terrain, water);
    expect(natureInstanceCount(scene)).toBeLessThan(originalCount);
    expect(
      natureMeshes(scene, false).some((mesh) =>
        mesh.thinInstanceGetWorldMatrices().some((matrix) => {
          const point = matrix.getTranslation();
          return (
            Math.floor(point.x / GAME_CONSTANTS.grid.metersPerTile) === tileX &&
            Math.floor(point.z / GAME_CONSTANTS.grid.metersPerTile) === tileZ
          );
        }),
      ),
    ).toBe(false);
    terrain.vegetationSuppression.fill(255);
    meshes.set(0, 0, terrain, water);
    expect(natureMeshes(scene, false)).toHaveLength(0);
    expect(natureMeshes(scene, true)).toHaveLength(0);
    meshes.setTreeDensityPercent(GAME_CONSTANTS.vegetation.densityMinPercent);
    meshes.setTreeDensityPercent(GAME_CONSTANTS.vegetation.densityMaxPercent);
    expect(natureMeshes(scene, false)).toHaveLength(0);
    meshes.remove(0, 0);
    meshes.set(0, 0, terrain, water);
    expect(natureMeshes(scene, false)).toHaveLength(0);
    terrain.vegetationSuppression.fill(0);
    meshes.set(0, 0, terrain, water);
    expect(natureMeshes(scene, false).length).toBeGreaterThan(0);
  } finally {
    meshes.dispose();
    scene.dispose();
    engine.dispose();
  }
});

it("rebases road meshes, removes road-covered trees and disposes road resources", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const shadows = new TerrainShadows(
    scene,
    GAME_CONSTANTS.graphics.testShadowMapSize,
  );
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const pixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
  const art = {
    palette: new Uint8Array(GAME_CONSTANTS.palette.coreColorCount * 4).fill(
      255,
    ),
    textureIndices: Array.from(
      { length: GAME_CONSTANTS.terrain.displaySurfaceSnow + 1 },
      () => new Uint8Array(pixels * pixels),
    ),
  };
  const meshes = new ChunkMeshSet(
    scene,
    new Mesh("template", scene),
    art,
    shadows,
  );
  const terrain = buildTerrainGeometry(
    new Int16Array(side * side * GAME_CONSTANTS.terrain.cornersPerTile),
    new Uint8Array(side * side),
    0,
    0,
    () => undefined,
    () => undefined,
  );
  const water = buildWaterGeometry(terrain, new Int32Array(), 0, 0, {
    minX: 0,
    minZ: 0,
    maxX: side - 1,
    maxZ: side - 1,
  });
  try {
    meshes.set(0, 0, terrain, water);
    expect(natureMeshes(scene, false).length).toBeGreaterThan(0);
    terrain.roads = buildRoadGeometry(
      Array.from({ length: side * side }, (_, index) => ({
        id: "core:street/straight",
        x: index % side,
        z: Math.floor(index / side),
        rotMirror: 0,
        baseHeight: 0,
        flags: 0,
      })),
      0,
      0,
    );
    terrain.bridges = buildBridgeGeometry(
      [
        {
          id: "core:street/straight",
          x: 0,
          z: 0,
          rotMirror: 0,
          baseHeight: GAME_CONSTANTS.terrain.bridgeLevelSteps,
          flags: GAME_CONSTANTS.roads.bridgeFlag,
        },
      ],
      0,
      0,
      [],
      { piers: [], abutments: [] },
    );
    meshes.set(0, 0, terrain, water);
    expect(natureMeshes(scene, false)).toHaveLength(0);
    const road = scene.getMeshByName("roads-0,0");
    const deck = scene.getMeshByName("bridgeSurface-0,0");
    const structure = scene.getMeshByName("bridgeStructure-0,0");
    const sun = scene.getLightByName("terrain-sun");
    shadows.setEnabled(true);
    const normalBias = GAME_CONSTANTS.graphics.shadowNormalBiasOptions[1];
    shadows.setNormalBias(normalBias);
    const activeGenerator = sun?.getShadowGenerator();
    if (!(activeGenerator instanceof ShadowGenerator)) {
      throw new Error("Shadow generator is unavailable.");
    }
    expect(activeGenerator.normalBias).toBe(0);
    expect(sun?.getShadowGenerator()?.getShadowMap()?.renderList).toEqual(
      expect.arrayContaining([deck, structure]),
    );
    const material = road?.material;
    expect(road).not.toBeNull();
    meshes.setOrigin(GAME_CONSTANTS.grid.metersPerChunkEdge, 0);
    expect(road?.position.x).toBe(-GAME_CONSTANTS.grid.metersPerChunkEdge);
    expect(deck?.position.x).toBe(road?.position.x);
    expect(structure?.position.x).toBe(road?.position.x);
    terrain.roads = undefined;
    terrain.bridges = undefined;
    meshes.set(0, 0, terrain, water);
    expect(road?.isDisposed()).toBe(true);
    expect(deck?.isDisposed()).toBe(true);
    expect(structure?.isDisposed()).toBe(true);
    expect(sun?.getShadowGenerator()?.getShadowMap()?.renderList).not.toContain(
      deck,
    );
    expect(sun?.getShadowGenerator()?.getShadowMap()?.renderList).not.toContain(
      structure,
    );
    expect(scene.materials).not.toContain(material);
    expect(natureMeshes(scene, false).length).toBeGreaterThan(0);
  } finally {
    meshes.dispose();
    shadows.dispose();
    scene.dispose();
    engine.dispose();
  }
});

it("switches all road and bridge parts by level without rebuilding chunks", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const pixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
  const art = {
    palette: new Uint8Array(GAME_CONSTANTS.palette.coreColorCount * 4).fill(
      255,
    ),
    textureIndices: Array.from(
      { length: GAME_CONSTANTS.terrain.displaySurfaceSnow + 1 },
      () => new Uint8Array(pixels * pixels),
    ),
  };
  const meshes = new ChunkMeshSet(scene, new Mesh("template", scene), art);
  const terrain = buildTerrainGeometry(
    new Int16Array(side * side * GAME_CONSTANTS.terrain.cornersPerTile),
    new Uint8Array(side * side),
    0,
    0,
    () => undefined,
    () => undefined,
  );
  const water = buildWaterGeometry(terrain, new Int32Array(), 0, 0, {
    minX: 0,
    minZ: 0,
    maxX: side - 1,
    maxZ: side - 1,
  });
  const steps = GAME_CONSTANTS.terrain.bridgeLevelSteps;
  const placements: RoadRenderPlacement[] = [];
  const seams: RoadRenderSeam[] = [];
  for (const [x, baseHeight, flags] of [
    [0, 0, 0],
    [4, steps, GAME_CONSTANTS.roads.bridgeFlag],
    [8, steps * 2, GAME_CONSTANTS.roads.bridgeFlag],
  ]) {
    const first = {
      id: "core:highway/straight",
      x,
      z: 0,
      rotMirror: 0,
      baseHeight,
      flags,
    };
    const second = { ...first, x: x + 1 };
    placements.push(first, second);
    seams.push({
      first,
      second,
      normal: [1, 0],
      seamType: "median_barrier",
      auxStart: false,
      auxEnd: false,
      gore: false,
    });
  }
  terrain.roads = buildRoadGeometry(
    placements,
    0,
    0,
    seams,
    "ground",
    [],
    () => 0,
  );
  terrain.bridges = buildBridgeGeometry(
    placements,
    0,
    0,
    seams,
    {
      piers: [4, 8].map((x, index) => ({
        x,
        z: 0,
        deckX: x,
        deckZ: 0,
        topSteps: steps * (index + 1),
        bottomSteps: 0,
        column: true,
        beam: false,
      })),
      abutments: [],
    },
    [],
    () => 0,
  );
  const rebuilds = vi.spyOn(meshes, "set");
  try {
    meshes.setSelectedRoadLevel(1);
    meshes.set(0, 0, terrain, water);
    const names = [
      "roads",
      "roadBarriers",
      "bridgeSurface",
      "bridgeBarriers",
      "bridgeStructure",
    ];
    const rendered = names.map((name) => {
      const mesh = scene.getMeshByName(`${name}-0,0`);
      if (!(mesh instanceof Mesh)) throw new Error(`Missing ${name}.`);
      if (!(mesh.material instanceof MultiMaterial))
        throw new Error(`Missing ${name} level materials.`);
      expect(mesh.material.subMaterials[1]?.alpha).toBe(
        GAME_CONSTANTS.roads.roadOtherLevelOpacity,
      );
      return mesh;
    });
    const geometry = rendered.map((mesh) => mesh.geometry);
    const indices = () =>
      rendered.map((mesh) =>
        mesh.subMeshes.map((subMesh) => subMesh.materialIndex),
      );
    expect(indices()).toEqual([[1], [1], [0, 1], [0, 1], [0, 1]]);

    meshes.setSelectedRoadLevel(2);
    expect(indices()).toEqual([[1], [1], [1, 0], [1, 0], [1, 0]]);
    meshes.setSelectedRoadLevel(0);
    expect(indices()).toEqual([[0], [0], [0, 0], [0, 0], [0, 0]]);
    meshes.setSelectedRoadLevel(1);
    expect(rendered.map((mesh) => mesh.geometry)).toEqual(geometry);
    expect(rebuilds).toHaveBeenCalledTimes(1);
  } finally {
    meshes.dispose();
    scene.dispose();
    engine.dispose();
  }
});

it("repositions, replaces, and disposes water meshes with their terrain chunk", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const pixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
  const art = {
    palette: new Uint8Array(GAME_CONSTANTS.palette.coreColorCount * 4).fill(
      255,
    ),
    textureIndices: Array.from(
      { length: GAME_CONSTANTS.terrain.displaySurfaceSnow + 1 },
      () => new Uint8Array(pixels * pixels),
    ),
  };
  const shadows = new TerrainShadows(
    scene,
    GAME_CONSTANTS.graphics.testShadowMapSize,
  );
  const meshes = new ChunkMeshSet(
    scene,
    new Mesh("template", scene),
    art,
    shadows,
  );
  const terrain = buildTerrainGeometry(
    new Int16Array(side * side * GAME_CONSTANTS.terrain.cornersPerTile),
    new Uint8Array(side * side),
    0,
    0,
    () => undefined,
    () => undefined,
  );
  const bounds = { minX: 0, minZ: 0, maxX: side - 1, maxZ: side - 1 };
  const wet = buildWaterGeometry(
    terrain,
    new Int32Array([0, 0, 9, 0, 0, 0, 1, 0, 0, 0, 0, 0]),
    0,
    0,
    bounds,
  );
  const dry = buildWaterGeometry(terrain, new Int32Array(), 0, 0, bounds);
  meshes.set(0, 0, terrain, wet);
  const water = scene.getMeshByName("water-0,0");
  const detailed = natureMeshes(scene, false);
  const simplified = natureMeshes(scene, true);
  expect(water).not.toBeNull();
  expect(water?.receiveShadows).toBe(true);
  shadows.setEnabled(true);
  expect(
    scene.getLightByName("terrain-sun")?.getShadowGenerator()?.getShadowMap()
      ?.renderList,
  ).not.toContain(water);
  expect(detailed.length).toBeGreaterThan(0);
  expect(simplified).toHaveLength(detailed.length);
  for (const mesh of detailed) {
    const lod = scene.getMeshByName(
      mesh.name.replace("nature-", "nature-lod-"),
    );
    if (!(lod instanceof Mesh)) throw new Error(`Missing LOD for ${mesh.name}`);
    expect(mesh.thinInstanceCount).toBeGreaterThan(0);
    expect(lod.thinInstanceCount).toBe(mesh.thinInstanceCount);
    expect(lod.getTotalIndices()).toBeLessThan(mesh.getTotalIndices());
    expect(
      lod.getVertexBuffer(VertexBuffer.ColorInstanceKind)?.getData(),
    ).toEqual(mesh.getVertexBuffer(VertexBuffer.ColorInstanceKind)?.getData());
    expect(
      lod.thinInstanceGetWorldMatrices().map((matrix) => [...matrix.m]),
    ).toEqual(
      mesh.thinInstanceGetWorldMatrices().map((matrix) => [...matrix.m]),
    );
  }
  const trees = detailed.find((mesh) => !isGroundCover(mesh));
  const treesLod = simplified.find((mesh) => !isGroundCover(mesh));
  const cover = detailed.find(isGroundCover);
  const coverLod = simplified.find(isGroundCover);
  if (!trees || !treesLod || !cover || !coverLod)
    throw new Error("Expected trees and ground cover in the chunk.");
  const billboard = scene.getMeshByName("nature-billboards-0,0");
  if (!(billboard instanceof Mesh))
    throw new Error("Missing chunk billboards.");
  const instances = (filter: (mesh: Mesh) => boolean) =>
    detailed
      .filter(filter)
      .reduce((sum, mesh) => sum + mesh.thinInstanceCount, 0);
  const solidInstances = instances((mesh) => !isGroundCover(mesh));
  expect(billboard.getTotalIndices()).toBe(3 * instances(() => true));
  expect(billboard.hasThinInstances).toBe(false);
  const drawnBillboards = () =>
    billboard.isEnabled()
      ? billboard.subMeshes.reduce((sum, sub) => sum + sub.indexCount, 0) / 3
      : 0;
  expect(trees.isEnabled()).toBe(true);
  expect(treesLod.isEnabled()).toBe(false);
  expect(cover.isEnabled()).toBe(true);
  const {
    lodViewHeightMeters: threshold,
    billboardLodMultiplier,
    lodHysteresisFraction,
    groundCoverHideViewHeightMeters,
  } = GAME_CONSTANTS.vegetation;
  const setViewHeight = (height: number, lod?: number) =>
    meshes.setTreeLodViewHeight(height, 600, lod);
  const returnThreshold = threshold * (1 - lodHysteresisFraction);
  setViewHeight(threshold);
  expect(trees.isEnabled()).toBe(false);
  expect(cover.isEnabled()).toBe(false);
  expect(coverLod.isEnabled()).toBe(true);
  setViewHeight(groundCoverHideViewHeightMeters);
  expect(cover.isEnabled()).toBe(false);
  expect(coverLod.isEnabled()).toBe(false);
  expect(trees.isEnabled()).toBe(false);
  setViewHeight(threshold);
  expect(trees.isEnabled()).toBe(false);
  expect(treesLod.isEnabled()).toBe(true);
  expect(coverLod.isEnabled()).toBe(true);
  const farThreshold = threshold * billboardLodMultiplier;
  expect(billboard.isEnabled()).toBe(false);
  setViewHeight(farThreshold);
  expect(billboard.isEnabled()).toBe(true);
  expect(treesLod.isEnabled()).toBe(false);
  expect(coverLod.isEnabled()).toBe(false);
  setViewHeight(farThreshold * (1 - lodHysteresisFraction));
  expect(billboard.isEnabled()).toBe(true);
  setViewHeight(farThreshold * (1 - lodHysteresisFraction) - 1);
  expect(billboard.isEnabled()).toBe(false);
  expect(treesLod.isEnabled()).toBe(true);
  setViewHeight((threshold + returnThreshold) / 2);
  expect(treesLod.isEnabled()).toBe(true);
  setViewHeight(returnThreshold - 1);
  expect(trees.isEnabled()).toBe(true);
  expect(treesLod.isEnabled()).toBe(false);
  setViewHeight(1);
  expect(cover.isEnabled()).toBe(true);
  expect(coverLod.isEnabled()).toBe(false);
  setViewHeight(threshold, threshold * 2);
  expect(trees.isEnabled()).toBe(true);
  setViewHeight(threshold, threshold);
  expect(treesLod.isEnabled()).toBe(true);
  setViewHeight(farThreshold);
  // Ground cover is already hidden at this height; one range draws all solid props.
  expect(drawnBillboards()).toBe(solidInstances);
  expect(billboard.subMeshes).toHaveLength(1);
  meshes.setTreeLodViewHeight(640, 320);
  expect(drawnBillboards()).toBeGreaterThan(0);
  expect(drawnBillboards()).toBeLessThan(solidInstances);
  setViewHeight(farThreshold);
  expect(drawnBillboards()).toBe(solidInstances);
  setViewHeight(threshold, threshold / billboardLodMultiplier);
  expect(drawnBillboards()).toBeGreaterThan(solidInstances);
  expect(billboard.subMeshes).toHaveLength(1);
  meshes.setLotBillboards("0,0", [
    {
      prop: "legacy-tree",
      x: 1,
      y: 2,
      z: 3,
      scale: 1,
      tint: [1, 1, 1],
      sizeBand: 32,
      groundCover: false,
    },
  ]);
  const combined = scene.getMeshByName(billboard.name);
  if (!(combined instanceof Mesh)) throw new Error("Missing combined batch.");
  expect(billboard.isDisposed()).toBe(true);
  expect(combined.isEnabled()).toBe(true);
  expect(combined.getTotalIndices()).toBe(3 * (instances(() => true) + 1));
  expect(combined.subMeshes).toHaveLength(1);
  setViewHeight(threshold);
  meshes.setOrigin(GAME_CONSTANTS.grid.metersPerChunkEdge, 0);
  expect(water?.position.x).toBe(-GAME_CONSTANTS.grid.metersPerChunkEdge);
  expect(trees.position.x).toBe(-GAME_CONSTANTS.grid.metersPerChunkEdge);
  expect(treesLod.position.x).toBe(-GAME_CONSTANTS.grid.metersPerChunkEdge);
  expect(combined.position.x).toBe(-GAME_CONSTANTS.grid.metersPerChunkEdge);
  expect(scene.getMeshByName(billboard.name)).toBe(combined);
  meshes.setLotBillboards("0,0", []);
  expect(combined.isDisposed()).toBe(true);
  expect(scene.getMeshByName(billboard.name)?.getTotalIndices()).toBe(
    3 * instances(() => true),
  );
  meshes.set(0, 0, terrain, wet);
  expect(natureMeshes(scene, false)).toHaveLength(detailed.length);
  expect(
    natureMeshes(scene, true)
      .find((mesh) => mesh.name === treesLod.name)
      ?.isEnabled(),
  ).toBe(true);
  expect(
    natureMeshes(scene, false)
      .find((mesh) => mesh.name === trees.name)
      ?.isEnabled(),
  ).toBe(false);
  meshes.setTreeDensityPercent(0);
  expect(natureMeshes(scene, true)).toHaveLength(0);
  meshes.setTreeDensityPercent(GAME_CONSTANTS.vegetation.defaultDensityPercent);
  expect(
    natureMeshes(scene, true)
      .find((mesh) => !isGroundCover(mesh))
      ?.isEnabled(),
  ).toBe(true);
  meshes.set(0, 0, terrain, dry);
  expect(scene.getMeshByName("water-0,0")).toBeNull();
  meshes.set(0, 0, terrain, wet);
  meshes.remove(0, 0);
  expect(natureMeshes(scene, false)).toHaveLength(0);
  expect(natureMeshes(scene, true)).toHaveLength(0);
  meshes.set(0, 0, terrain, wet);
  expect(
    natureMeshes(scene, false).filter((mesh) => mesh.name === trees.name),
  ).toHaveLength(1);
  meshes.dispose();
  expect(scene.getMeshByName("water-0,0")).toBeNull();
  expect(scene.getMeshByName("chunk-0,0")).toBeNull();
  shadows.dispose();
  scene.dispose();
  engine.dispose();
});

it("rebuilds wall shadow casters and rebases them with the chunk", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const shadows = new TerrainShadows(
    scene,
    GAME_CONSTANTS.graphics.testShadowMapSize,
  );
  const pixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
  const art = {
    palette: new Uint8Array(GAME_CONSTANTS.palette.coreColorCount * 4).fill(
      255,
    ),
    textureIndices: Array.from(
      { length: GAME_CONSTANTS.terrain.displaySurfaceSnow + 1 },
      () => new Uint8Array(pixels * pixels),
    ),
  };
  const meshes = new ChunkMeshSet(
    scene,
    new Mesh("template", scene),
    art,
    shadows,
  );
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const make = (raised: boolean) => {
    const heights = new Int16Array(
      side * side * GAME_CONSTANTS.terrain.cornersPerTile,
    );
    if (raised) heights.fill(2, (side + 1) * 4, (side + 2) * 4);
    return buildTerrainGeometry(
      heights,
      new Uint8Array(side * side),
      0,
      0,
      () => undefined,
      () => undefined,
    );
  };
  const dry = {
    positions: new Float32Array(),
    uvs: new Float32Array(),
    colors: new Float32Array(),
    indices: new Uint16Array(),
    waterMask: new Uint8Array(Math.ceil((side * side) / 8)),
  };
  meshes.set(0, 0, make(true), dry);
  shadows.setEnabled(true);
  const wall = scene.getMeshByName("walls-0,0");
  const ground = scene.getMeshByName("chunk-0,0");
  const sun = scene.getLightByName("terrain-sun");
  expect(wall).not.toBeNull();
  expect(wall?.receiveShadows).toBe(true);
  expect(ground?.receiveShadows).toBe(true);
  const normalBias = GAME_CONSTANTS.graphics.shadowNormalBiasOptions[1];
  const shadowRenderList = sun
    ?.getShadowGenerator()
    ?.getShadowMap()?.renderList;
  expect(shadowRenderList).toContain(wall);
  expect(shadowRenderList).not.toContain(ground);
  shadows.setNormalBias(normalBias);
  const activeGenerator = sun?.getShadowGenerator();
  if (!(activeGenerator instanceof ShadowGenerator)) {
    throw new Error("Shadow generator is unavailable.");
  }
  expect(activeGenerator.normalBias).toBe(0);
  shadows.setMapSize(GAME_CONSTANTS.graphics.shadowMapSize);
  expect(sun?.getShadowGenerator()?.getShadowMap()?.getSize().width).toBe(
    GAME_CONSTANTS.graphics.shadowMapSize,
  );
  const resizedGenerator = sun?.getShadowGenerator();
  if (!(resizedGenerator instanceof ShadowGenerator)) {
    throw new Error("Resized shadow generator is unavailable.");
  }
  expect(resizedGenerator.normalBias).toBe(0);
  expect(sun?.getShadowGenerator()?.getShadowMap()?.renderList).toContain(wall);
  meshes.setOrigin(GAME_CONSTANTS.grid.metersPerChunkEdge, 0);
  expect(wall?.position.x).toBe(-GAME_CONSTANTS.grid.metersPerChunkEdge);
  meshes.set(0, 0, make(false), dry);
  expect(scene.getMeshByName("walls-0,0")).toBeNull();
  expect(sun?.getShadowGenerator()?.getShadowMap()?.renderList).not.toContain(
    wall,
  );
  shadows.setEnabled(false);
  shadows.setMapSize(GAME_CONSTANTS.graphics.testShadowMapSize);
  expect(sun?.getShadowGenerator()).toBeNull();
  shadows.setEnabled(true);
  expect(sun?.getShadowGenerator()?.getShadowMap()?.getSize().width).toBe(
    GAME_CONSTANTS.graphics.testShadowMapSize,
  );
  expect(sun?.getShadowGenerator()?.getShadowMap()?.renderList).toHaveLength(0);
  meshes.dispose();
  expect(sun?.getShadowGenerator()?.getShadowMap()?.renderList).toHaveLength(0);
  shadows.dispose();
  scene.dispose();
  engine.dispose();
});
