import { describe, expect, it } from "vitest";
import { setRoadLevelMaterialIndices } from "./road-material";

describe("road level materials", () => {
  it("switches submesh materials without changing geometry", () => {
    const subMeshes = [
      { materialIndex: 1 },
      { materialIndex: 1 },
      { materialIndex: 1 },
    ];
    const groups = [
      {
        levelMask: 1 << 1,
        verticesStart: 0,
        verticesCount: 3,
        indexStart: 0,
        indexCount: 3,
      },
      {
        levelMask: (1 << 1) | (1 << 2),
        verticesStart: 3,
        verticesCount: 3,
        indexStart: 3,
        indexCount: 3,
      },
      {
        levelMask: (1 << 0) | (1 << 1),
        verticesStart: 6,
        verticesCount: 3,
        indexStart: 6,
        indexCount: 3,
      },
    ];
    const geometry = { positions: new Float32Array([0, 0, 0]) };
    const originalGeometry = geometry;

    setRoadLevelMaterialIndices(subMeshes, groups, 0);
    expect(subMeshes.map(({ materialIndex }) => materialIndex)).toEqual([
      0, 0, 0,
    ]);
    setRoadLevelMaterialIndices(subMeshes, groups, 1);
    expect(subMeshes.map(({ materialIndex }) => materialIndex)).toEqual([
      0, 0, 0,
    ]);
    setRoadLevelMaterialIndices(subMeshes, groups, 2);

    expect(subMeshes.map(({ materialIndex }) => materialIndex)).toEqual([
      1, 0, 1,
    ]);
    expect(geometry).toBe(originalGeometry);
  });
});
