import { GAME_CONSTANTS } from "@vgdev/shared";
import type { NeighborTile } from "./terrain-geometry";

export interface WallGeometry {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
}

export function buildWallGeometry(tile: NeighborTile): WallGeometry {
  const { grid, terrain } = GAME_CONSTANTS;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const edges = [
    { dx: 0, dz: 1, own: [0, 1], other: [3, 2] },
    { dx: 1, dz: 0, own: [1, 2], other: [0, 3] },
    { dx: 0, dz: -1, own: [2, 3], other: [1, 0] },
    { dx: -1, dz: 0, own: [3, 0], other: [2, 1] },
  ];
  for (let z = 0; z < grid.tilesPerChunkEdge; z++) {
    for (let x = 0; x < grid.tilesPerChunkEdge; x++) {
      const own = tile(x, z);
      if (!own) throw new Error(`Missing wall terrain at ${x},${z}.`);
      const corners = [
        [x, z + 1],
        [x + 1, z + 1],
        [x + 1, z],
        [x, z],
      ];
      for (const edge of edges) {
        const other = tile(x + edge.dx, z + edge.dz);
        if (!other) continue;
        const high = edge.own.map((corner) => own[corner]);
        const low = edge.other.map((corner) => other[corner]);
        const differences = [high[0] - low[0], high[1] - low[1]];
        if (Math.max(...differences) <= 0) continue;
        // Only the higher side owns the face; crossing edges split at equal height.
        const crossing =
          Math.min(...differences) < 0
            ? differences[0] / (differences[0] - differences[1])
            : 0;
        const start = differences[0] < 0 ? crossing : 0;
        const end = differences[1] < 0 ? crossing : 1;
        const interpolate = (values: readonly number[], t: number) =>
          values[0] + (values[1] - values[0]) * t;
        const a = corners[edge.own[0]];
        const b = corners[edge.own[1]];
        const point = (t: number, heights: readonly number[]) => [
          interpolate([a[0], b[0]], t) * grid.metersPerTile,
          interpolate(heights, t) * terrain.heightStepMeters,
          interpolate([a[1], b[1]], t) * grid.metersPerTile,
        ];
        const base = positions.length / 3;
        positions.push(
          ...point(start, high),
          ...point(start, low),
          ...point(end, low),
          ...point(end, high),
        );
        for (let corner = 0; corner < terrain.cornersPerTile; corner++)
          normals.push(edge.dx, 0, edge.dz);
        uvs.push(
          start,
          interpolate(high, start),
          start,
          interpolate(low, start),
          end,
          interpolate(low, end),
          end,
          interpolate(high, end),
        );
        if (differences[0] > 0) indices.push(base, base + 1, base + 2);
        if (differences[1] > 0) indices.push(base, base + 2, base + 3);
      }
    }
  }
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    uvs: Float32Array.from(uvs),
    indices: Uint16Array.from(indices),
  };
}
