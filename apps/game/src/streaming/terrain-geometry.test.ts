import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { buildTerrainGeometry, displaySurface } from "./terrain-geometry";

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const corners = GAME_CONSTANTS.terrain.cornersPerTile;

function chunk(): Int16Array {
  return new Int16Array(side * side * corners);
}

function surfaces(): Uint8Array {
  return new Uint8Array(side * side);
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
const noNeighborSurface = () => undefined;

describe("display surfaces", () => {
  const terrain = GAME_CONSTANTS.terrain;
  const sea = 3;

  it("caps high ground with snow over a bare alpine rock belt", () => {
    const snow = sea + terrain.snowLineSteps;
    const alpine = sea + terrain.alpineRockSteps;
    expect(
      displaySurface(terrain.surfaceGrass, [snow, snow, snow + 1, snow], sea),
    ).toBe(terrain.displaySurfaceSnow);
    expect(
      displaySurface(
        terrain.surfaceGrass,
        [alpine, alpine + 1, alpine, alpine],
        sea,
      ),
    ).toBe(terrain.surfaceRock);
    expect(
      displaySurface(
        terrain.surfaceDirt,
        [alpine, alpine, alpine, alpine],
        sea,
      ),
    ).toBe(terrain.surfaceRock);
    expect(
      displaySurface(
        terrain.surfaceGrass,
        [alpine - 1, alpine, alpine, alpine],
        sea,
      ),
    ).toBe(terrain.surfaceGrass);
    expect(
      displaySurface(terrain.surfaceGrass, [snow - 1, snow, snow, snow], sea),
    ).toBe(terrain.surfaceRock);
  });

  it("keeps built and low surfaces and works only with a known sea level", () => {
    const snow = sea + terrain.snowLineSteps;
    const high = [snow, snow, snow, snow] as const;
    expect(displaySurface(terrain.surfacePavement, high, sea)).toBe(
      terrain.surfacePavement,
    );
    expect(displaySurface(terrain.surfaceGrass, high, undefined)).toBe(
      terrain.surfaceGrass,
    );
    expect(displaySurface(terrain.surfaceGrass, [0, 0, 1, 0], sea)).toBe(
      terrain.surfaceGrass,
    );
  });

  it("applies to the chunk and its halo", () => {
    const heights = chunk().fill(sea + terrain.snowLineSteps);
    const geometry = buildTerrainGeometry(
      heights,
      surfaces(),
      0,
      0,
      noNeighbor,
      noNeighborSurface,
      sea,
    );
    expect(
      geometry.surfaceHalo.every(
        (surface) => surface === terrain.displaySurfaceSnow,
      ),
    ).toBe(true);
  });
});
describe("terrain geometry", () => {
  it("preserves terrain surfaces in the tile halo", () => {
    const tileSurfaces = surfaces();
    tileSurfaces[0] = GAME_CONSTANTS.terrain.surfaceSand;
    tileSurfaces[1] = GAME_CONSTANTS.terrain.surfaceRock;
    const geometry = buildTerrainGeometry(
      chunk(),
      tileSurfaces,
      0,
      0,
      noNeighbor,
      noNeighborSurface,
    );
    const haloWidth = side + GAME_CONSTANTS.terrain.surfaceHaloTiles * 2;
    const haloOffset = GAME_CONSTANTS.terrain.surfaceHaloTiles;

    expect(geometry.surfaceHalo[haloOffset * haloWidth + haloOffset]).toBe(
      GAME_CONSTANTS.terrain.surfaceSand,
    );
    expect(geometry.surfaceHalo[haloOffset * haloWidth + haloOffset + 1]).toBe(
      GAME_CONSTANTS.terrain.surfaceRock,
    );
  });

  it("darkens grass slopes in the palette even without shadow settings", () => {
    const heights = chunk();
    setTile(heights, 0, 0, [0, 0, 0, 0]);
    setTile(heights, 1, 0, [0, 1, 0, 0]);
    const geometry = buildTerrainGeometry(
      heights,
      surfaces(),
      0,
      0,
      noNeighbor,
      noNeighborSurface,
    );
    expect(geometry.lightingBands[1]).toBeLessThan(geometry.lightingBands[0]);
  });
  it("triangulates every tile form with upward normals", () => {
    const meters = GAME_CONSTANTS.grid.metersPerTile;
    for (let mask = 0; mask < 16; mask++) {
      const heights = chunk();
      const values = Array.from({ length: corners }, (_, i) => (mask >> i) & 1);
      setTile(heights, 0, 0, values);
      const mesh = buildTerrainGeometry(
        heights,
        surfaces(),
        0,
        0,
        noNeighbor,
        noNeighborSurface,
      );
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
      buildTerrainGeometry(
        heights,
        surfaces(),
        0,
        0,
        (x, z) =>
          x === 0 && z === side ? [farHeight, farHeight, 0, 1] : undefined,
        noNeighborSurface,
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
    const southwest = buildTerrainGeometry(
      data(-1, -1),
      surfaces(),
      -1,
      -1,
      noNeighbor,
      noNeighborSurface,
    );
    const east = buildTerrainGeometry(
      data(0, -1),
      surfaces(),
      0,
      -1,
      noNeighbor,
      noNeighborSurface,
    );
    const north = buildTerrainGeometry(
      data(-1, 0),
      surfaces(),
      -1,
      0,
      noNeighbor,
      noNeighborSurface,
    );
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
      buildTerrainGeometry(
        new Int16Array(1),
        surfaces(),
        0,
        0,
        noNeighbor,
        noNeighborSurface,
      ),
    ).toThrow();
    const heights = chunk();
    setTile(heights, 0, 0, [0, 2, 0, 0]);
    expect(() =>
      buildTerrainGeometry(
        heights,
        surfaces(),
        0,
        0,
        noNeighbor,
        noNeighborSurface,
      ),
    ).toThrow();
  });

  it("includes neighboring surface ids in the halo and quantizes lighting", () => {
    const surfaceData = surfaces();
    surfaceData.fill(GAME_CONSTANTS.terrain.surfaceGrass);
    const alternatingSlopes = chunk();
    for (let z = 0; z < side; z++) {
      for (let x = 0; x < side; x++) {
        const heightAtX = (coordinate: number) => ((coordinate % 2) + 2) % 2;
        setTile(alternatingSlopes, x, z, [
          heightAtX(x),
          heightAtX(x + 1),
          heightAtX(x + 1),
          heightAtX(x),
        ]);
      }
    }
    const geometry = buildTerrainGeometry(
      alternatingSlopes,
      surfaceData,
      0,
      0,
      noNeighbor,
      (x, z) =>
        x === -1 && z >= 0 && z < side
          ? GAME_CONSTANTS.terrain.surfaceRock
          : undefined,
    );
    const haloWidth = side + GAME_CONSTANTS.terrain.surfaceHaloTiles * 2;
    expect(
      geometry.surfaceHalo[GAME_CONSTANTS.terrain.surfaceHaloTiles * haloWidth],
    ).toBe(GAME_CONSTANTS.terrain.surfaceRock);
    expect(new Set(geometry.lightingBands).size).toBeGreaterThan(1);
    expect(geometry.lightingBands[0]).toBeLessThan(
      GAME_CONSTANTS.terrain.lightingLevels,
    );
  });
});
