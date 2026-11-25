import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { buildTerrainGeometry } from "./terrain-geometry";

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const corners = GAME_CONSTANTS.terrain.cornersPerTile;

function chunk(): Int16Array {
  return new Int16Array(side * side * corners);
}

function setTile(
  heights: Int16Array,
  x: number,
  z: number,
  values: readonly number[],
): void {
  heights.set(values, (z * side + x) * corners);
}

const noNeighbor = () => undefined;

describe("terrain geometry", () => {
  it("triangulates every tile form with upward normals", () => {
    const meters = GAME_CONSTANTS.grid.metersPerTile;
    for (let mask = 0; mask < 16; mask++) {
      const heights = chunk();
      const values = Array.from({ length: corners }, (_, i) => (mask >> i) & 1);
      setTile(heights, 0, 0, values);
      const mesh = buildTerrainGeometry(heights, 0, 0, noNeighbor);
      expect([...mesh.positions.slice(0, 12)]).toEqual([
        0,
        values[0] * GAME_CONSTANTS.terrain.heightStepMeters,
        meters,
        meters,
        values[1] * GAME_CONSTANTS.terrain.heightStepMeters,
        meters,
        meters,
        values[2] * GAME_CONSTANTS.terrain.heightStepMeters,
        0,
        0,
        values[3] * GAME_CONSTANTS.terrain.heightStepMeters,
        0,
      ]);
      for (let corner = 0; corner < corners; corner++) {
        expect(mesh.normals[corner * 3 + 1]).toBeGreaterThan(0);
      }
      if (values.reduce((sum, value) => sum + value, 0) % 2 === 1) {
        const sharedDiagonal = values[0] === values[2] ? [0, 2] : [1, 3];
        const first = [...mesh.indices.slice(0, 3)];
        const second = [...mesh.indices.slice(3, 6)];
        expect(first.filter((value) => second.includes(value)).sort()).toEqual(
          sharedDiagonal,
        );
      }
    }
  });

  it("chooses a saddle diagonal from the neighboring slope", async () => {
    const heights = chunk();
    setTile(heights, 0, side - 1, [1, 0, 1, 0]);
    const make = (farHeight: number) =>
      buildTerrainGeometry(heights, 0, 0, (x, z) =>
        x === 0 && z === side ? [farHeight, farHeight, 0, 1] : undefined,
      );
    const offset = (side - 1) * side * 6;
    const first = make(0);
    const second = make(1);
    const base = (side - 1) * side * corners;
    expect([...first.indices.slice(offset, offset + 6)]).toEqual([
      base,
      base + 2,
      base + 1,
      base,
      base + 3,
      base + 2,
    ]);
    expect([...second.indices.slice(offset, offset + 6)]).toEqual([
      base,
      base + 3,
      base + 1,
      base + 1,
      base + 3,
      base + 2,
    ]);
    const hash = await crypto.subtle.digest(
      "SHA-256",
      new Uint16Array(first.indices),
    );
    expect(
      [...new Uint8Array(hash)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join(""),
    ).toBe("ce2caafd70f3f54535c974bcce8ad5441f554ae4df12f3d1fa7728496f77cb31");
  });

  it("keeps vertices and world UVs coincident across negative chunk boundaries", () => {
    function height(x: number, z: number): number {
      return (((x + z) % 2) + 2) % 2;
    }
    function data(cx: number, cz: number): Int16Array {
      const result = chunk();
      for (let z = 0; z < side; z++) {
        for (let x = 0; x < side; x++) {
          const gx = cx * side + x;
          const gz = cz * side + z;
          setTile(result, x, z, [
            height(gx, gz + 1),
            height(gx + 1, gz + 1),
            height(gx + 1, gz),
            height(gx, gz),
          ]);
        }
      }
      return result;
    }
    const southwest = buildTerrainGeometry(data(-1, -1), -1, -1, noNeighbor);
    const east = buildTerrainGeometry(data(0, -1), 0, -1, noNeighbor);
    const north = buildTerrainGeometry(data(-1, 0), -1, 0, noNeighbor);
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    for (let index = 0; index < side; index++) {
      for (const [leftCorner, rightCorner] of [
        [1, 0],
        [2, 3],
      ]) {
        const leftVertex = (index * side + side - 1) * corners + leftCorner;
        const rightVertex = index * side * corners + rightCorner;
        expect(southwest.positions[leftVertex * 3] - size).toBe(
          east.positions[rightVertex * 3],
        );
        expect(southwest.positions[leftVertex * 3 + 1]).toBe(
          east.positions[rightVertex * 3 + 1],
        );
        expect(southwest.positions[leftVertex * 3 + 2]).toBe(
          east.positions[rightVertex * 3 + 2],
        );
        expect([
          ...southwest.uvs.slice(leftVertex * 2, leftVertex * 2 + 2),
        ]).toEqual([...east.uvs.slice(rightVertex * 2, rightVertex * 2 + 2)]);
      }
      for (const [southCorner, northCorner] of [
        [0, 3],
        [1, 2],
      ]) {
        const southVertex = ((side - 1) * side + index) * corners + southCorner;
        const northVertex = index * corners + northCorner;
        expect(southwest.positions[southVertex * 3]).toBe(
          north.positions[northVertex * 3],
        );
        expect(southwest.positions[southVertex * 3 + 1]).toBe(
          north.positions[northVertex * 3 + 1],
        );
        expect(southwest.positions[southVertex * 3 + 2] - size).toBe(
          north.positions[northVertex * 3 + 2],
        );
        expect([
          ...southwest.uvs.slice(southVertex * 2, southVertex * 2 + 2),
        ]).toEqual([...north.uvs.slice(northVertex * 2, northVertex * 2 + 2)]);
      }
    }
  });

  it("rejects malformed or invalid chunk heights", () => {
    expect(() =>
      buildTerrainGeometry(new Int16Array(1), 0, 0, noNeighbor),
    ).toThrow();
    const heights = chunk();
    setTile(heights, 0, 0, [0, 2, 0, 0]);
    expect(() => buildTerrainGeometry(heights, 0, 0, noNeighbor)).toThrow();
  });
});
