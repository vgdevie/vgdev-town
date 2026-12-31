import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { describe, expect, it } from "vitest";
import type { Scene } from "@babylonjs/core/scene.js";
import {
  activeMeshStats,
  meshCategory,
  meshInstanceCount,
} from "./perf-metrics";

function fakeMesh(
  name: string,
  parentNames: readonly string[] = [],
  extra: object = {},
): AbstractMesh {
  let parent: { name: string; parent: unknown } | null = null;
  for (const parentName of [...parentNames].reverse()) {
    parent = { name: parentName, parent };
  }
  return { name, parent, ...extra } as unknown as AbstractMesh;
}

describe("perf metrics", () => {
  it("groups meshes by the renderer naming conventions", () => {
    expect(meshCategory(fakeMesh("chunk-1,2"))).toBe("terrain");
    expect(meshCategory(fakeMesh("chunk-border-1,2"))).toBe("borders");
    expect(meshCategory(fakeMesh("bridgeSurface-0,0"))).toBe("roads");
    expect(meshCategory(fakeMesh("roadBarriers-0,0"))).toBe("walls");
    expect(meshCategory(fakeMesh("nature-lod-pine-0,0"))).toBe("nature");
    expect(meshCategory(fakeMesh("nature-billboards-0,0"))).toBe("nature_far");
    expect(meshCategory(fakeMesh("vehicles-car-rect"))).toBe("vehicles");
    expect(
      meshCategory(
        fakeMesh("building-3,4-props-1-prop-bench", [
          "building-3,4-props-1",
          "building-3,4",
        ]),
      ),
    ).toBe("lot_props");
    expect(
      meshCategory(
        fakeMesh("building-3,4-vehicles-0-car", ["building-3,4-vehicles-0"]),
      ),
    ).toBe("lot_vehicles");
    expect(
      meshCategory(fakeMesh("building-3,4-mass_a", ["LOD0", "building-3,4"])),
    ).toBe("buildings");
    expect(meshCategory(fakeMesh("building-lod2-3,4"))).toBe("buildings_lod2");
    expect(meshCategory(fakeMesh("brush-preview"))).toBe("other");
  });

  it("counts thin instances and merged silhouette triangles", () => {
    expect(
      meshInstanceCount(
        fakeMesh("nature-billboards-0,0", [], {
          subMeshes: [{ indexCount: 30 }, { indexCount: 6 }],
        }),
        "nature_far",
      ),
    ).toBe(12);
    expect(
      meshInstanceCount(
        fakeMesh("vehicles-car-model", [], { thinInstanceCount: 7 }),
        "vehicles",
      ),
    ).toBe(7);
    expect(meshInstanceCount(fakeMesh("chunk-0,0"), "terrain")).toBe(1);
  });

  it("counts geometry sources, triangles and materials of active meshes", () => {
    const material = {};
    const geometry = (indices: number) => ({
      getTotalIndices: () => indices,
      material,
    });
    const source = fakeMesh("building-0,0-mass", [], geometry(36));
    const instance = () =>
      fakeMesh("building-1,0-mass", [], {
        ...geometry(36),
        sourceMesh: source,
      });
    const data = [
      source,
      instance(),
      instance(),
      fakeMesh("vehicles-car", [], {
        ...geometry(6),
        material: {},
        thinInstanceCount: 5,
      }),
      fakeMesh("nature-billboards-0,0", [], {
        ...geometry(36),
        subMeshes: [{ indexCount: 36 }],
      }),
    ];
    const stats = activeMeshStats({
      getActiveMeshes: () => ({ data, length: data.length }),
    } as unknown as Scene);

    expect(stats.categories.buildings).toEqual({
      meshes: 3,
      instances: 3,
      sources: 1,
      triangles: 36,
    });
    expect(stats.categories.vehicles).toMatchObject({
      sources: 1,
      triangles: 10,
    });
    expect(stats.categories.nature_far.triangles).toBe(12);
    expect(stats.categories.terrain.sources).toBe(0);
    expect(stats).toMatchObject({
      activeMaterials: 2,
      hardwareInstances: 2,
      thinInstances: 5,
    });
  });
});
