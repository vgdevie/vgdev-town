import { describe, expect, it } from "vitest";
import { roadPathFromTiles } from "./road-tools";

describe("roadPathFromTiles", () => {
  const bounds = { minX: -4, minZ: -4, maxX: 4, maxZ: 4 };

  it("creates straight and 45-degree paths in all eight directions", () => {
    const directions = [
      [0, -1],
      [1, -1],
      [1, 0],
      [1, 1],
      [0, 1],
      [-1, 1],
      [-1, 0],
      [-1, -1],
    ] as const;
    for (const [stepX, stepZ] of directions) {
      expect(roadPathFromTiles([0, 0], [stepX * 3, stepZ * 3], bounds)).toEqual(
        [
          [0, 0],
          [stepX, stepZ],
          [stepX * 2, stepZ * 2],
          [stepX * 3, stepZ * 3],
        ],
      );
    }
    expect(roadPathFromTiles([0, 0], [3, 2], bounds)).toEqual([
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
    ]);
  });

  it("rejects zero-length and out-of-bounds paths", () => {
    expect(roadPathFromTiles([0, 0], [0, 0], bounds)).toBeUndefined();
    expect(roadPathFromTiles([0, 0], [5, 0], bounds)).toBeUndefined();
    expect(roadPathFromTiles([-5, 0], [-3, 0], bounds)).toBeUndefined();
  });
});
