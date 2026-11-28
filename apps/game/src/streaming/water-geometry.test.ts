import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { buildTerrainGeometry } from "./terrain-geometry";
import { buildWaterGeometry } from "./water-geometry";

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const corners = GAME_CONSTANTS.terrain.cornersPerTile;
const bounds = { minX: 0, minZ: 0, maxX: side - 1, maxZ: side - 1 };

function terrain(tiles: readonly [number, number, readonly number[]][]) {
  const heights = new Int16Array(side * side * corners);
  for (const [x, z, values] of tiles) {
    heights.set(values, (z * side + x) * corners);
  }
  return buildTerrainGeometry(
    heights,
    new Uint8Array(side * side),
    0,
    0,
    () => undefined,
    () => undefined,
  );
}

function waterTile(
  x: number,
  z: number,
  heights: readonly number[],
  depth = 1,
  edges: readonly number[] = [],
): number[] {
  const [nw, ne, se, sw] = heights;
  const body = [
    new Set(heights).size > 1 ? 1 : 0,
    Math.sign(nw + sw - ne - se),
    Math.sign(sw + se - nw - ne),
    depth,
    ...heights,
    edges.length > 0 ? 1 : 0,
    ...edges,
  ];
  return [x, z, body.length, ...body];
}

describe("water geometry", () => {
  it("uses the exact terrain triangles and offset for every tile shape", () => {
    for (let mask = 0; mask < 16; mask++) {
      const heights = Array.from(
        { length: corners },
        (_, index) => (mask >> index) & 1,
      );
      const ground = terrain([[0, 0, heights]]);
      const mesh = buildWaterGeometry(
        ground,
        Int32Array.from(waterTile(0, 0, heights)),
        0,
        0,
        bounds,
      );
      expect(mesh.waterMask[0] & 1).toBe(1);
      expect([...mesh.indices.slice(0, 6)]).toEqual([
        ...ground.indices.slice(0, 6),
      ]);
      for (let vertex = 0; vertex < corners; vertex++) {
        expect(mesh.positions[vertex * 3]).toBe(ground.positions[vertex * 3]);
        expect(mesh.positions[vertex * 3 + 1]).toBeCloseTo(
          ground.positions[vertex * 3 + 1] +
            GAME_CONSTANTS.water.surfaceOffsetMeters,
        );
        expect(mesh.positions[vertex * 3 + 2]).toBe(
          ground.positions[vertex * 3 + 2],
        );
      }
    }
  });

  it("adds a display-only overlay on matching dry terrain and supports opting out", () => {
    const height = [0, 0, 0, 0];
    const ground = terrain([[0, 0, height]]);
    const data = Int32Array.from(waterTile(0, 0, height));
    const mesh = buildWaterGeometry(ground, data, 0, 0, bounds);
    const overlays = [...mesh.colors].filter(
      (_, index) => index % 4 === 0 && mesh.colors[index] === 0,
    );
    expect(overlays.length).toBeGreaterThan(0);
    expect(mesh.waterMask[0]).toBe(1);
    const disabled = buildWaterGeometry(
      ground,
      data,
      0,
      0,
      bounds,
      () => false,
    );
    expect(disabled.positions).toHaveLength(corners * 3);
    expect(disabled.waterMask).toEqual(mesh.waterMask);
    const base = GAME_CONSTANTS.water.depthPaletteShades.length + 1;
    expect(Math.floor(mesh.colors[3] / base ** (4 + 1)) % base).toBe(1);
    expect(Math.floor(disabled.colors[3] / base ** (4 + 1)) % base).toBe(0);
  });

  it("overlays every stored terrain surface without changing the mask", () => {
    const height = [0, 0, 0, 0];
    const data = Int32Array.from(waterTile(0, 0, height));
    for (
      let surface = 0;
      surface <= GAME_CONSTANTS.terrain.surfacePavement;
      surface++
    ) {
      const ground = buildTerrainGeometry(
        new Int16Array(side * side * corners),
        new Uint8Array(side * side).fill(surface),
        0,
        0,
        () => undefined,
        () => undefined,
      );
      const mesh = buildWaterGeometry(ground, data, 0, 0, bounds);
      expect(mesh.positions.length).toBeGreaterThan(corners * 3);
      expect(mesh.waterMask[0]).toBe(1);
    }
  });

  it("uses halo water across chunk boundaries but not across a height discontinuity", () => {
    const flat = [0, 0, 0, 0];
    const raised = [2, 2, 2, 2];
    const data = Int32Array.from(waterTile(side, 0, flat));
    const wideBounds = { ...bounds, maxX: side * 2 - 1 };
    const mesh = buildWaterGeometry(terrain([]), data, 0, 0, wideBounds);
    expect(mesh.positions.length).toBeGreaterThan(0);
    expect(mesh.waterMask.every((value) => value === 0)).toBe(true);
    const cliff = buildWaterGeometry(
      terrain([
        [side - 1, 0, raised],
        [side - 1, 1, raised],
      ]),
      data,
      0,
      0,
      wideBounds,
    );
    expect(cliff.positions).toHaveLength(0);
  });

  it("uses neighbor depths across a chunk seam and does not invent a shore outside the map", () => {
    const height = [0, 0, 0, 0];
    const ground = terrain([[side - 1, 0, height]]);
    const mesh = buildWaterGeometry(
      ground,
      Int32Array.from([
        ...waterTile(side - 1, 0, height, 2),
        ...waterTile(side, 0, height, 3),
      ]),
      0,
      0,
      { minX: 0, minZ: 0, maxX: side * 2 - 1, maxZ: side - 1 },
    );
    const packed = mesh.colors[3];
    const base = GAME_CONSTANTS.water.depthPaletteShades.length + 1;
    expect(Math.floor(packed / base) % base).toBe(3);
    expect(Math.floor(packed / base ** 2) % base).toBe(2);
  });

  it("shares the same averaged corner depth across four chunks", () => {
    const height = [0, 0, 0, 0];
    const x = side - 1;
    const data = Int32Array.from([
      ...waterTile(x, x, height, 1),
      ...waterTile(x + 1, x, height, 2),
      ...waterTile(x, x + 1, height, 3),
      ...waterTile(x + 1, x + 1, height, 3),
    ]);
    const wideBounds = {
      minX: 0,
      minZ: 0,
      maxX: side * 2 - 1,
      maxZ: side * 2 - 1,
    };
    const meters = GAME_CONSTANTS.grid.metersPerTile;
    for (const [cx, cz] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ]) {
      const mesh = buildWaterGeometry(terrain([]), data, cx, cz, wideBounds);
      const depths: number[] = [];
      for (let vertex = 0; vertex < mesh.positions.length / 3; vertex++) {
        if (
          mesh.colors[vertex * 4] > 0 &&
          mesh.positions[vertex * 3] + cx * side * meters === side * meters &&
          mesh.positions[vertex * 3 + 2] + cz * side * meters === side * meters
        )
          depths.push(mesh.colors[vertex * 4]);
      }
      expect(depths).toEqual([2.25]);
    }
  });

  it("spreads a depth transition across both tiles even at the map edge", () => {
    const height = [0, 0, 0, 0];
    const mesh = buildWaterGeometry(
      terrain([]),
      Int32Array.from([
        ...waterTile(0, 0, height, 1),
        ...waterTile(1, 0, height, 3),
      ]),
      0,
      0,
      bounds,
    );
    const depths = Array.from(
      { length: 8 },
      (_, vertex) => mesh.colors[vertex * 4],
    );
    expect(depths).toEqual([1, 2, 2, 1, 2, 3, 3, 2]);
  });

  it("does not blend corner depths across drops or diagonal-only contact", () => {
    const high = [2, 2, 2, 2];
    const low = [0, 0, 0, 0];
    const waterfall = [1, 0, 1, 0, 1, 1, 1, 1, 1];
    const mesh = buildWaterGeometry(
      terrain([
        [0, 0, high],
        [1, 0, low],
      ]),
      Int32Array.from([
        ...waterTile(0, 0, high, 1, waterfall),
        ...waterTile(1, 0, low, 3),
      ]),
      0,
      0,
      bounds,
    );
    const depths: number[] = [];
    for (let vertex = 0; vertex < mesh.positions.length / 3; vertex++) {
      if (
        mesh.colors[vertex * 4] > 0 &&
        mesh.positions[vertex * 3] === GAME_CONSTANTS.grid.metersPerTile &&
        mesh.positions[vertex * 3 + 2] === 0
      )
        depths.push(mesh.colors[vertex * 4]);
    }
    expect(depths).toEqual([1, 3]);

    const diagonal = buildWaterGeometry(
      terrain([]),
      Int32Array.from([...waterTile(0, 0, low, 1), ...waterTile(1, 1, low, 3)]),
      0,
      0,
      bounds,
    );
    expect(diagonal.colors[4]).toBe(1);
    expect(diagonal.colors[(4 + 3) * 4]).toBe(3);
  });

  it("splits crossing drops without inverted faces and adds spray to waterfalls", () => {
    const own = [0, 1, 0, 0];
    const other = [0, 0, 0, 1];
    const crossing = [1, 0, 2, 0, 1, 1, 2, 1, 0, 1, 2, 1, 1, 0, 0];
    const ground = terrain([
      [0, 0, own],
      [1, 0, other],
    ]);
    const mesh = buildWaterGeometry(
      ground,
      Int32Array.from([
        ...waterTile(0, 0, own, 1, crossing),
        ...waterTile(1, 0, other),
      ]),
      0,
      0,
      bounds,
    );
    const rapidVertices = [...mesh.colors].filter(
      (_, index) => index % 4 === 0 && mesh.colors[index] === -1,
    );
    expect(rapidVertices).toHaveLength(8);
    for (let vertex = 4; vertex < 12; vertex += 4) {
      expect(mesh.positions[vertex * 3 + 1]).toBeGreaterThanOrEqual(
        mesh.positions[(vertex + 1) * 3 + 1],
      );
      expect(mesh.positions[(vertex + 2) * 3 + 1]).toBeGreaterThanOrEqual(
        mesh.positions[(vertex + 3) * 3 + 1],
      );
    }

    const high = [3, 3, 3, 3];
    const low = [0, 0, 0, 0];
    const waterfall = [1, 0, 1, 0, 1, 1, 1, 1, 1];
    const fall = buildWaterGeometry(
      terrain([
        [0, 0, high],
        [1, 0, low],
      ]),
      Int32Array.from([
        ...waterTile(0, 0, high, 1, waterfall),
        ...waterTile(1, 0, low),
      ]),
      0,
      0,
      bounds,
    );
    expect(
      [...fall.colors].filter(
        (_, index) => index % 4 === 0 && fall.colors[index] === -3,
      ),
    ).toHaveLength(GAME_CONSTANTS.water.sprayParticlesPerWaterfall * 4);
  });

  it("rejects malformed edge records instead of drawing incomplete water", () => {
    const data = Int32Array.from(
      waterTile(0, 0, [0, 0, 0, 0], 1, [1, 0, 1, 0, 0, 1, 1, 1, 1]),
    );
    expect(() => buildWaterGeometry(terrain([]), data, 0, 0, bounds)).toThrow();
  });
});
