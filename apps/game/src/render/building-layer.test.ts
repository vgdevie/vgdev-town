import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { expect, it, vi } from "vitest";
import {
  isBlenderProp,
  isEffectOnlyProp,
  PROP_CATALOG,
} from "../../../../assets/props/catalog.mts";
import {
  BuildingMaterials,
  LotPropTemplates,
  isBuildingMetadata,
  mergeLod1MeshGroups,
  placeLotProps,
  validateLod1MaterialBudget,
} from "./building-assets";
import type { PlacedBuildingInstance } from "../streaming/chunk-buildings";
import {
  BuildingLayer,
  buildingLod,
  buildingThreeLod,
  mergeLod2Template,
} from "./building-layer";
import { buildingLodBlend } from "./building-lod-dither";

it("keeps baked LOD1 surfaces in the opaque depth-writing pass", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const root = new TransformNode("LOD1", scene);
  const flat = new StandardMaterial("flat", scene);
  const surface = MeshBuilder.CreateBox("LOD1-surfaces", {}, scene);
  surface.parent = root;
  surface.hasVertexAlpha = true;
  const materials = Object.create(
    BuildingMaterials.prototype,
  ) as BuildingMaterials;
  Reflect.set(materials, "bakedLod1Surfaces", () => flat);
  try {
    const { mergedMeshes } = materials.optimizeLod1(root, [surface]);
    expect(mergedMeshes[0].hasVertexAlpha).toBe(false);
    expect(flat.needAlphaBlendingForMesh(mergedMeshes[0])).toBeFalsy();
    const instance = mergedMeshes[0].createInstance("placed-surfaces");
    expect(flat.needAlphaBlendingForMesh(instance)).toBeFalsy();
  } finally {
    root.dispose(false, false);
    flat.dispose();
    scene.dispose();
    engine.dispose();
  }
});

it.each([
  [1, -1],
  [2, -1],
  [1, 1],
  [2, 1],
])(
  "preserves LOD2 face winding for %i meshes with Z scale %i",
  (count, scale) => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const root = new TransformNode("gltf-root", scene);
    root.scaling.z = scale;
    const sources = Array.from({ length: count }, (_, index) => {
      const mesh = MeshBuilder.CreateBox(`box-${index}`, {}, scene);
      mesh.parent = root;
      mesh.position.x = index * 2;
      return mesh;
    });
    const originalGeometry = sources.map((mesh) => ({
      indices: Array.from(mesh.getIndices() ?? []),
      positions: Array.from(mesh.getVerticesData("position") ?? []),
    }));
    const meshes = sources.map((mesh) => mesh.clone(`${mesh.name}-copy`));
    try {
      const merged = mergeLod2Template(meshes);
      if (!merged) throw new Error("Missing LOD2 template.");
      const positions = merged.getVerticesData("position");
      const normals = merged.getVerticesData("normal");
      const indices = merged.getIndices();
      if (!positions || !normals || !indices)
        throw new Error("Missing geometry.");
      for (let i = 0; i < indices.length; i += 3) {
        const a = Vector3.FromArray(positions, indices[i] * 3);
        const b = Vector3.FromArray(positions, indices[i + 1] * 3);
        const c = Vector3.FromArray(positions, indices[i + 2] * 3);
        const normal = Vector3.FromArray(normals, indices[i] * 3);
        expect(
          Vector3.Dot(Vector3.Cross(b.subtract(a), c.subtract(a)), normal),
        ).toBeLessThan(0);
      }
      for (const [index, source] of sources.entries()) {
        expect(Array.from(source.getIndices() ?? [])).toEqual(
          originalGeometry[index].indices,
        );
        expect(Array.from(source.getVerticesData("position") ?? [])).toEqual(
          originalGeometry[index].positions,
        );
      }
    } finally {
      root.dispose(false, false);
      scene.dispose();
      engine.dispose();
    }
  },
);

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
    paintSeed: 0,
  };
  const rebuild = Reflect.get(layer, "rebuildLotVehicleBatch") as (
    key: string,
    placements: readonly (typeof placement)[],
  ) => void;
  const batchMesh = (key: string) => {
    const mesh = scene.getMeshByName(`building-chunk-${key}-vehicle-rects`);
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

it("switches between LOD0, LOD1 and one chunk LOD2 with hysteresis", () => {
  const { lodViewHeightMeters, lod2ViewHeightMeters, lodHysteresisFraction } =
    GAME_CONSTANTS.building;
  expect(buildingThreeLod(lodViewHeightMeters - 1, 0)).toBe(0);
  expect(buildingThreeLod(lodViewHeightMeters, 0)).toBe(1);
  expect(buildingThreeLod(lod2ViewHeightMeters - 1, 1)).toBe(1);
  expect(buildingThreeLod(lod2ViewHeightMeters, 1)).toBe(2);
  expect(
    buildingThreeLod(lod2ViewHeightMeters * (1 - lodHysteresisFraction), 2),
  ).toBe(1);
  expect(
    buildingThreeLod(lodViewHeightMeters * (1 - lodHysteresisFraction) - 1, 1),
  ).toBe(0);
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

it("shows only LOD2 in the white world and restores LOD, decor and shadows after it", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const casters = new Set<unknown>();
  const shadows = {
    add: (mesh: unknown) => casters.add(mesh),
    remove: (mesh: unknown) => casters.delete(mesh),
  };
  const layer = new BuildingLayer(
    scene,
    0,
    (error) => {
      throw error;
    },
    () => {},
    () => {},
    shadows,
  );
  const parts = {
    levels: [new TransformNode("near", scene), new TransformNode("far", scene)],
    props: [
      new TransformNode("props0", scene),
      new TransformNode("props1", scene),
    ],
    vehicles: new TransformNode("vehicles", scene),
    casters: [
      [MeshBuilder.CreateBox("near-caster", {}, scene)],
      [MeshBuilder.CreateBox("far-caster", {}, scene)],
    ],
  };
  const node = {
    ...parts,
    anchor: new TransformNode("building", scene),
    propMeshes: [[], []],
    propSizeBands: [],
  };
  const lod2 = {
    root: new TransformNode("lod2", scene),
    mesh: MeshBuilder.CreateBox("lod2-box", {}, scene),
    x: 0,
    z: 0,
  };
  lod2.root.setEnabled(false);
  (Reflect.get(layer, "chunks") as Map<string, unknown[]>).set("0,0", [node]);
  (Reflect.get(layer, "lod2Batches") as Map<string, unknown>).set("0,0", lod2);
  (Reflect.get(layer, "updateLod") as (node: unknown) => void).call(
    layer,
    node,
  );
  const state = () => ({
    levels: parts.levels.map((level) => level.isEnabled()),
    props: parts.props.map((props) => props.isEnabled()),
    vehicles: parts.vehicles.isEnabled(),
    lod2: lod2.root.isEnabled(),
    casters: [...casters],
  });
  try {
    const before = state();
    expect(before.casters).toEqual(parts.casters[0]);
    layer.setInfoWhite(true);
    expect(state()).toEqual({
      levels: [false, false],
      props: [false, false],
      vehicles: false,
      lod2: true,
      casters: [lod2.mesh],
    });
    // Zooming does not bring the detail back.
    layer.setViewHeight(10, 600);
    expect(parts.levels.map((level) => level.isEnabled())).toEqual([
      false,
      false,
    ]);
    layer.setInfoWhite(false);
    expect(state()).toEqual(before);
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
  const geometryProps = PROP_CATALOG.filter((prop) => !isEffectOnlyProp(prop));
  try {
    const steamSources = PROP_CATALOG.filter(
      ({ effect }) => effect?.kind === "steam",
    );
    expect(steamSources).toHaveLength(5);
    for (const [index, prop] of steamSources.entries()) {
      expect(prop.lods, prop.id).toEqual([[], []]);
      expect(prop.effect, prop.id).toEqual({
        kind: "steam",
        height: 0,
        intensity: index + 1,
      });
    }

    const [detail, simplified] = [full, simple].map((templates) =>
      placeLotProps(
        templates,
        {
          props: geometryProps.map(({ id }, index) => ({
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
    for (const [index, prop] of geometryProps.entries()) {
      const detailed = detail[index];
      const coarse = simplified[index];
      expect(detailed.material?.getActiveTextures(), prop.id).toHaveLength(
        prop.category === "tree" || isBlenderProp(prop) ? 1 : 0,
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

it("lights spires only at night and keeps plumes out of simplified meshes", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const templates = new LotPropTemplates(scene);
  const simple = new LotPropTemplates(scene, true);
  try {
    const spire = templates.createProp(
      "spire",
      "core:prop/roof_spire_needle",
      null,
    );
    const beacon = spire.getChildMeshes()[0];
    expect(beacon.isEnabled()).toBe(false);
    templates.setGameTime(0);
    expect(beacon.isEnabled()).toBe(true);
    spire.setEnabled(false);
    expect(beacon.isEnabled()).toBe(false);
    spire.setEnabled(true);
    templates.setGameTime(GAME_CONSTANTS.traffic.gameDaySeconds / 2);
    expect(beacon.isEnabled()).toBe(false);
    for (const kind of ["smoke", "steam"]) {
      const levels = ["low", "medium", "high", "heavy", "massive"];
      const counts = levels.map((intensity) => {
        const id = `core:prop/industrial_${kind}_${intensity}`;
        expect(
          simple.createProp("simplified", id, null).getChildMeshes(),
        ).toHaveLength(0);
        const prop = templates.createProp("detail", id, null);
        if (kind === "smoke") expect(prop.getTotalVertices()).toBe(0);
        const [plume] = prop.getChildMeshes();
        if (!(plume instanceof Mesh)) throw new Error("Missing plume mesh");
        return plume.thinInstanceCount;
      });
      expect(counts[0]).toBeGreaterThan(0);
      expect(counts[1]).toBeGreaterThan(counts[0]);
      for (let level = 2; level < counts.length; level++) {
        expect(counts[level]).toBeGreaterThan(counts[level - 1]);
      }
    }
    const chiller = "core:prop/industrial_chiller_hex";
    const [rotor] = templates
      .createProp("fans", chiller, null)
      .getChildMeshes();
    if (!(rotor instanceof Mesh)) throw new Error("Missing rotor mesh");
    expect(rotor.thinInstanceCount).toBe(6);
    const update = vi.spyOn(rotor, "thinInstanceBufferUpdated");
    scene.onBeforeRenderObservable.notifyObservers(scene);
    expect(update).toHaveBeenCalledWith("matrix");
    expect(
      simple.createProp("still-fans", chiller, null).getChildMeshes(),
    ).toHaveLength(0);
  } finally {
    templates.dispose();
    simple.dispose();
    scene.dispose();
    engine.dispose();
  }
});

it("batches Blender decoration by asset and keeps roof height after a world-origin shift", () => {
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
  const near = MeshBuilder.CreateBox("near-prop", {}, scene);
  near.position.set(1, 8, 2);
  const metadata = { props: [{ asset: "core:prop/roof_ac_compact" }] };
  const instance: PlacedBuildingInstance = {
    assetId: "core:building/test",
    originX: 16,
    originZ: 0,
    width: 1,
    depth: 1,
    baseHeight: 0,
    rotation: 1,
  };
  const node = { instance, propMeshes: [[near], []], propSizeBands: [10] };
  const chunkX = GAME_CONSTANTS.grid.metersPerChunkEdge;
  const build: (
    key: string,
    x: number,
    z: number,
    nodes: unknown[],
    loaded: unknown[],
  ) => void = Reflect.get(layer, "buildPropBatch");
  try {
    build.call(
      layer,
      "1,0",
      chunkX,
      0,
      [node, { ...node, instance: { ...instance, originZ: 1 } }],
      [{ metadata }, { metadata }],
    );
    const mesh = scene.getMeshByName(
      `building-chunk-1,0-props-1-${metadata.props[0].asset}`,
    );
    if (!(mesh instanceof Mesh)) throw new Error("Missing roof prop batch.");
    const detail = scene.getMeshByName(
      `building-chunk-1,0-props-0-${metadata.props[0].asset}`,
    );
    if (!(detail instanceof Mesh)) throw new Error("Missing detailed batch.");
    expect(near.isDisposed()).toBe(true);
    expect(detail.isEnabled()).toBe(true);
    expect(detail.receiveShadows).toBe(true);
    expect(detail.thinInstanceCount).toBe(2);
    expect(
      detail.thinInstanceGetWorldMatrices()[0].getTranslation().asArray(),
    ).toEqual([7, 8, 4]);
    expect(mesh.isEnabled()).toBe(false);
    layer.setViewHeight(100, 1000, 100, 80);
    expect(detail.isEnabled()).toBe(false);
    expect(mesh.isEnabled()).toBe(true);
    expect(mesh.thinInstanceCount).toBe(2);
    expect(
      mesh.thinInstanceGetWorldMatrices()[0].getTranslation().asArray(),
    ).toEqual([7, 8, 4]);
    layer.setOrigin(chunkX, 0);
    expect(mesh.getAbsolutePosition().x).toBe(0);
    layer.setViewHeight(160, 1000, 100, 80);
    expect(mesh.isEnabled()).toBe(false);
    layer.removeChunk(1, 0);
    expect(mesh.isDisposed()).toBe(true);
  } finally {
    layer.dispose();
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
