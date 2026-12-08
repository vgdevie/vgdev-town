/** Builds deterministic terrain meshes and tile-aligned textures for chunks. */
// spec: 10#рельефная сетка
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  buildWallGeometry,
  type WallContext,
  type WallGeometry,
} from "./wall-geometry";
import type { RoadGeometry } from "./road-geometry";
import type { BridgeGeometry } from "./bridge-geometry";

type Corners = readonly [number, number, number, number];

export interface TerrainGeometry {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
  surfaceHalo: Uint8Array;
  lightingBands: Uint8Array;
  vegetationSuppression: Uint8Array;
  walls: WallGeometry;
  roads?: RoadGeometry;
  bridges?: BridgeGeometry;
}

export type NeighborTile = (x: number, z: number) => Corners | undefined;
export type NeighborSurface = (x: number, z: number) => number | undefined;

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const cornersPerTile = GAME_CONSTANTS.terrain.cornersPerTile;

function readTile(heights: Int16Array, x: number, z: number): Corners {
  const start = (z * side + x) * cornersPerTile;
  return [
    heights[start],
    heights[start + 1],
    heights[start + 2],
    heights[start + 3],
  ];
}

function diagonal(
  corners: Corners,
  x: number,
  z: number,
  tile: NeighborTile,
): 0 | 1 {
  const [nw, ne, se, sw] = corners;
  const isSaddle = nw === se && ne === sw && nw !== ne;
  if (!isSaddle) {
    return nw === se ? 0 : ne === sw ? 1 : 0;
  }

  // Compare each triangle's cross-edge slope with the neighboring tile.
  const edges = [
    {
      own: [nw, ne],
      other: tile(x, z + 1),
      shared: [3, 2],
      far: [0, 1],
      slopes: [se - ne, sw - nw],
    },
    {
      own: [ne, se],
      other: tile(x + 1, z),
      shared: [0, 3],
      far: [1, 2],
      slopes: [nw - ne, sw - se],
    },
    {
      own: [sw, se],
      other: tile(x, z - 1),
      shared: [0, 1],
      far: [3, 2],
      slopes: [nw - sw, ne - se],
    },
    {
      own: [nw, sw],
      other: tile(x - 1, z),
      shared: [1, 2],
      far: [0, 3],
      slopes: [se - sw, ne - nw],
    },
  ];
  const score = [0, 0];
  for (const edge of edges) {
    const neighbor = edge.other;
    if (
      !neighbor ||
      neighbor[edge.shared[0]] !== edge.own[0] ||
      neighbor[edge.shared[1]] !== edge.own[1]
    ) {
      continue;
    }
    const outward =
      neighbor[edge.far[0]] + neighbor[edge.far[1]] - edge.own[0] - edge.own[1];
    for (let choice = 0; choice < score.length; choice++) {
      const difference = 2 * edge.slopes[choice] + outward;
      score[choice] += difference * difference;
    }
  }
  return score[1] < score[0] ? 1 : 0;
}

/**
 * Display-only surface for natural ground high above the sea (B-14): snow caps
 * above the snow line and a bare rock belt below it. Chunk data is unchanged.
 */
export function displaySurface(
  surface: number,
  corners: Corners,
  seaLevelSteps: number | undefined,
): number {
  const terrain = GAME_CONSTANTS.terrain;
  if (
    seaLevelSteps === undefined ||
    (surface !== terrain.surfaceGrass && surface !== terrain.surfaceDirt)
  ) {
    return surface;
  }
  const low = Math.min(...corners);
  const altitude = low - seaLevelSteps;
  if (altitude >= terrain.snowLineSteps) {
    return terrain.displaySurfaceSnow;
  }
  if (altitude >= terrain.alpineRockSteps) {
    return terrain.surfaceRock;
  }
  return surface;
}

export function buildTerrainGeometry(
  heights: Int16Array,
  surfaces: Uint8Array,
  cx: number,
  cz: number,
  neighbor: NeighborTile,
  neighborSurface: NeighborSurface,
  seaLevelSteps?: number,
  wallContext?: WallContext,
): TerrainGeometry {
  if (
    heights.length !== side * side * cornersPerTile ||
    surfaces.length !== side * side ||
    !Number.isSafeInteger(cx) ||
    !Number.isSafeInteger(cz)
  ) {
    throw new RangeError("Invalid terrain chunk geometry input.");
  }
  const tileCount = side * side;
  const positions = new Float32Array(tileCount * cornersPerTile * 3);
  const normals = new Float32Array(positions.length);
  const uvs = new Float32Array(tileCount * cornersPerTile * 2);
  const indices = new Uint16Array(tileCount * 6);
  const lightingBands = new Uint8Array(tileCount);
  const haloWidth = side + GAME_CONSTANTS.terrain.surfaceHaloTiles * 2;
  const surfaceHalo = new Uint8Array(haloWidth * haloWidth);
  const meters = GAME_CONSTANTS.grid.metersPerTile;
  const heightStep = GAME_CONSTANTS.terrain.heightStepMeters;
  const getTile: NeighborTile = (x, z) =>
    x >= 0 && x < side && z >= 0 && z < side
      ? readTile(heights, x, z)
      : neighbor(x, z);

  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      const index = z * side + x;
      const corners = readTile(heights, x, z);
      if (
        Math.max(...corners) - Math.min(...corners) >
        GAME_CONSTANTS.terrain.maxCornerHeightDifferenceSteps
      ) {
        throw new RangeError(`Invalid terrain heights at tile ${x},${z}.`);
      }
      const coordinates = [
        [x, z + 1],
        [x + 1, z + 1],
        [x + 1, z],
        [x, z],
      ];
      for (let corner = 0; corner < cornersPerTile; corner++) {
        const [px, pz] = coordinates[corner];
        const vertex = index * cornersPerTile + corner;
        positions.set(
          [px * meters, corners[corner] * heightStep, pz * meters],
          vertex * 3,
        );
        uvs.set([cx * side + px, cz * side + pz], vertex * 2);
      }
      const base = index * cornersPerTile;
      const triangles =
        diagonal(corners, x, z, getTile) === 0
          ? [0, 2, 1, 0, 3, 2]
          : [0, 3, 1, 1, 3, 2];
      indices.set(
        triangles.map((corner) => base + corner),
        index * 6,
      );
    }
  }
  VertexData.ComputeNormals(positions, indices, normals);

  const lightDirection = GAME_CONSTANTS.terrain.lightDirection;
  const lightLength = Math.hypot(...lightDirection);
  for (let tile = 0; tile < tileCount; tile++) {
    const corners = readTile(heights, tile % side, Math.floor(tile / side));
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let corner = 0; corner < cornersPerTile; corner++) {
      const offset = (tile * cornersPerTile + corner) * 3;
      nx += normals[offset];
      ny += normals[offset + 1];
      nz += normals[offset + 2];
    }
    const normalLength = Math.hypot(nx, ny, nz);
    const illumination = Math.max(
      0,
      (nx * lightDirection[0] +
        ny * lightDirection[1] +
        nz * lightDirection[2]) /
        (normalLength * lightLength),
    );
    const illuminationBand = Math.min(
      GAME_CONSTANTS.terrain.lightingLevels - 1,
      Math.floor(illumination * GAME_CONSTANTS.terrain.lightingLevels),
    );
    const isSlope = Math.max(...corners) - Math.min(...corners) > 0;
    lightingBands[tile] = isSlope
      ? Math.max(0, illuminationBand - 1)
      : illuminationBand;
  }

  const haloTiles = GAME_CONSTANTS.terrain.surfaceHaloTiles;
  for (let z = -haloTiles; z < side + haloTiles; z++) {
    for (let x = -haloTiles; x < side + haloTiles; x++) {
      const ownSurface =
        x >= 0 && x < side && z >= 0 && z < side
          ? surfaces[z * side + x]
          : undefined;
      const edgeX = Math.max(0, Math.min(side - 1, x));
      const edgeZ = Math.max(0, Math.min(side - 1, z));
      const value =
        ownSurface ?? neighborSurface(x, z) ?? surfaces[edgeZ * side + edgeX];
      if (
        value === undefined ||
        value > GAME_CONSTANTS.terrain.surfacePavement
      ) {
        throw new RangeError(`Invalid terrain surface at tile ${x},${z}.`);
      }
      const corners = getTile(x, z) ?? readTile(heights, edgeX, edgeZ);
      surfaceHalo[(z + haloTiles) * haloWidth + x + haloTiles] = displaySurface(
        value,
        corners,
        seaLevelSteps,
      );
    }
  }

  return {
    positions,
    normals,
    uvs,
    indices,
    surfaceHalo,
    lightingBands,
    vegetationSuppression: new Uint8Array(Math.ceil(tileCount / 8)),
    walls: buildWallGeometry(getTile, wallContext),
  };
}
