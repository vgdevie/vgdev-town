/** buildWallGeometry: vertical wall faces along tile edges where terrain heights differ. */
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { EdgeOverrideWallType, EdgeSide } from "@vgdev/shared";
import type { NeighborTile } from "./terrain-geometry";

type WallType = Exclude<EdgeOverrideWallType, "auto">;

export interface WallEdgeContext {
  edgeFlag: number;
  isWater: boolean;
  hasRoad?: boolean;
  hasBuilding?: boolean;
  override?: WallType;
}

export type WallContext = (
  x: number,
  z: number,
  side: EdgeSide,
) => WallEdgeContext;

export interface WallGeometry {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  indices: Uint16Array;
}

const edges: readonly {
  dx: number;
  dz: number;
  own: readonly [number, number];
  other: readonly [number, number];
  side: EdgeSide;
  opposite: EdgeSide;
}[] = [
  {
    dx: 0,
    dz: 1,
    own: [0, 1],
    other: [3, 2],
    side: "north",
    opposite: "south",
  },
  {
    dx: 1,
    dz: 0,
    own: [1, 2],
    other: [0, 3],
    side: "east",
    opposite: "west",
  },
  {
    dx: 0,
    dz: -1,
    own: [2, 3],
    other: [1, 0],
    side: "south",
    opposite: "north",
  },
  {
    dx: -1,
    dz: 0,
    own: [3, 0],
    other: [2, 1],
    side: "west",
    opposite: "east",
  },
];

export function buildWallGeometry(
  tile: NeighborTile,
  getContext?: WallContext,
): WallGeometry {
  const { grid, terrain } = GAME_CONSTANTS;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  function addQuad(
    points: readonly (readonly [number, number, number])[],
    normal: readonly [number, number, number],
    uv: readonly (readonly [number, number])[],
    color: readonly number[],
    includeFirstTriangle = true,
    includeSecondTriangle = true,
  ): void {
    const base = positions.length / 3;
    for (const point of points) positions.push(...point);
    for (let vertex = 0; vertex < terrain.cornersPerTile; vertex++) {
      normals.push(...normal);
      colors.push(color[0], color[1], color[2], 1);
      uvs.push(...uv[vertex]);
    }
    if (includeFirstTriangle) indices.push(base, base + 1, base + 2);
    if (includeSecondTriangle) indices.push(base, base + 2, base + 3);
  }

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

        const context = getContext?.(x, z, edge.side);
        const neighborContext = getContext?.(
          x + edge.dx,
          z + edge.dz,
          edge.opposite,
        );
        const override = context?.override ?? neighborContext?.override;
        const isWater = context?.isWater || neighborContext?.isWater;
        const hasRoad = context?.hasRoad || neighborContext?.hasRoad;
        const hasBuilding =
          context?.hasBuilding || neighborContext?.hasBuilding;
        const edgeFlag = context?.edgeFlag ?? neighborContext?.edgeFlag;
        const type: WallType =
          override ??
          (isWater
            ? "quay"
            : hasRoad || hasBuilding || edgeFlag === terrain.edgeRetainingWall
              ? "retaining_wall"
              : edgeFlag === terrain.edgeCliff ||
                  Math.max(...differences) >= terrain.naturalCliffMinSteps
                ? "cliff"
                : "retaining_wall");
        const wallTint =
          type === "quay"
            ? terrain.wallQuayTint
            : type === "retaining_wall"
              ? terrain.wallRetainingTint
              : terrain.wallCliffTint;

        // The high side owns the face; crossing edges split where heights meet.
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
        const point = (t: number, heights: readonly number[]) =>
          [
            interpolate([a[0], b[0]], t) * grid.metersPerTile,
            interpolate(heights, t) * terrain.heightStepMeters,
            interpolate([a[1], b[1]], t) * grid.metersPerTile,
          ] as const;
        const bottomStart = interpolate(low, start);
        const bottomEnd = interpolate(low, end);
        const topStart = interpolate(high, start);
        const topEnd = interpolate(high, end);
        const plinthSteps =
          (terrain.wallPlinthHeightPixels * grid.metersPerPixel) /
          terrain.heightStepMeters;
        const plinthStart = Math.min(bottomStart + plinthSteps, topStart);
        const plinthEnd = Math.min(bottomEnd + plinthSteps, topEnd);
        const normal: [number, number, number] = [edge.dx, 0, edge.dz];
        const verticalUvs = (
          lowerStart: number,
          lowerEnd: number,
          upperStart: number,
          upperEnd: number,
        ) =>
          [
            [start, upperStart],
            [start, lowerStart],
            [end, lowerEnd],
            [end, upperEnd],
          ] as const;
        addQuad(
          [
            point(start, [plinthStart, plinthStart]),
            point(start, [bottomStart, bottomStart]),
            point(end, [bottomEnd, bottomEnd]),
            point(end, [plinthEnd, plinthEnd]),
          ],
          normal,
          verticalUvs(bottomStart, bottomEnd, plinthStart, plinthEnd),
          terrain.wallPlinthTint,
          differences[0] > 0,
          differences[1] > 0,
        );
        addQuad(
          [
            point(start, [topStart, topStart]),
            point(start, [plinthStart, plinthStart]),
            point(end, [plinthEnd, plinthEnd]),
            point(end, [topEnd, topEnd]),
          ],
          normal,
          verticalUvs(plinthStart, plinthEnd, topStart, topEnd),
          wallTint,
          differences[0] > 0,
          differences[1] > 0,
        );

        const capWidth = terrain.wallCapWidthPixels * grid.metersPerPixel;
        const capTrim = Math.min(
          capWidth,
          ((end - start) * grid.metersPerTile) / 2,
        );
        const tangentX = Math.sign(b[0] - a[0]);
        const tangentZ = Math.sign(b[1] - a[1]);
        const capStart = point(start, high);
        const capEnd = point(end, high);
        const capInset = (value: readonly number[], tangent: number) =>
          [
            value[0] + tangentX * capTrim * tangent - edge.dx * capWidth,
            value[1],
            value[2] + tangentZ * capTrim * tangent - edge.dz * capWidth,
          ] as const;
        addQuad(
          [capStart, capEnd, capInset(capEnd, -1), capInset(capStart, 1)],
          [0, 1, 0],
          [
            [start, 0],
            [end, 0],
            [end - capTrim / grid.metersPerTile, capWidth / grid.metersPerTile],
            [
              start + capTrim / grid.metersPerTile,
              capWidth / grid.metersPerTile,
            ],
          ],
          terrain.wallCapTint,
          differences[0] > 0,
          differences[1] > 0,
        );

        if (type === "quay") {
          const parapetHeight =
            terrain.quayParapetHeightPixels * grid.metersPerPixel;
          const parapetInset =
            terrain.quayParapetThicknessPixels * grid.metersPerPixel;
          const parapetTrim = Math.min(
            parapetInset,
            ((end - start) * grid.metersPerTile) / 2,
          );
          const outerTopStart = [
            capStart[0],
            capStart[1] + parapetHeight,
            capStart[2],
          ] as const;
          const outerTopEnd = [
            capEnd[0],
            capEnd[1] + parapetHeight,
            capEnd[2],
          ] as const;
          const innerStart = [
            capStart[0] + tangentX * parapetTrim - edge.dx * parapetInset,
            capStart[1],
            capStart[2] + tangentZ * parapetTrim - edge.dz * parapetInset,
          ] as const;
          const innerEnd = [
            capEnd[0] - tangentX * parapetTrim - edge.dx * parapetInset,
            capEnd[1],
            capEnd[2] - tangentZ * parapetTrim - edge.dz * parapetInset,
          ] as const;
          const innerTopStart = [
            innerStart[0],
            innerStart[1] + parapetHeight,
            innerStart[2],
          ] as const;
          const innerTopEnd = [
            innerEnd[0],
            innerEnd[1] + parapetHeight,
            innerEnd[2],
          ] as const;
          const parapetUv = [
            [start, 0],
            [start, parapetHeight / terrain.heightStepMeters],
            [end, parapetHeight / terrain.heightStepMeters],
            [end, 0],
          ] as const;
          addQuad(
            [capStart, outerTopStart, outerTopEnd, capEnd],
            normal,
            parapetUv,
            terrain.wallQuayTint,
            differences[0] > 0,
            differences[1] > 0,
          );
          addQuad(
            [innerStart, innerTopStart, innerTopEnd, innerEnd],
            [-edge.dx, 0, -edge.dz],
            parapetUv,
            terrain.wallQuayTint,
            differences[0] > 0,
            differences[1] > 0,
          );
          addQuad(
            [outerTopStart, innerTopStart, innerTopEnd, outerTopEnd],
            [0, 1, 0],
            [
              [start, 0],
              [start, parapetInset / grid.metersPerTile],
              [end, parapetInset / grid.metersPerTile],
              [end, 0],
            ],
            terrain.wallCapTint,
            differences[0] > 0,
            differences[1] > 0,
          );
        }
      }
    }
  }
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    uvs: Float32Array.from(uvs),
    colors: Float32Array.from(colors),
    indices: Uint16Array.from(indices),
  };
}
