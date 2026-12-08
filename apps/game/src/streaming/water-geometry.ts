/** Builds chunk-local water surfaces, depths, and shoreline geometry. */
// spec: 12#вода по тайлам
import { GAME_CONSTANTS, type WorldBounds } from "@vgdev/shared";
import type { NeighborTile, TerrainGeometry } from "./terrain-geometry";

type Corners = readonly [number, number, number, number];

interface DropSegment {
  start: number;
  end: number;
  ownIsHigher: boolean;
  waterfall: boolean;
}

interface WaterEdge {
  x: number;
  z: number;
  segments: DropSegment[];
}

interface WaterTile {
  x: number;
  z: number;
  flowX: number;
  flowZ: number;
  depth: number;
  corners: Corners;
  drops: WaterEdge[];
}

export interface WaterGeometry {
  positions: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  indices: Uint16Array;
  waterMask: Uint8Array;
}

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const cornersPerTile = GAME_CONSTANTS.terrain.cornersPerTile;
const key = (x: number, z: number) => `${x},${z}`;

function parseWaterTiles(data: Int32Array): Map<string, WaterTile> {
  const tiles = new Map<string, WaterTile>();
  let cursor = 0;
  while (cursor < data.length) {
    if (cursor + 3 > data.length)
      throw new RangeError("Invalid water tile header.");
    const x = data[cursor++];
    const z = data[cursor++];
    const length = data[cursor++];
    const end = cursor + length;
    if (length < 9 || end > data.length || tiles.has(key(x, z))) {
      throw new RangeError("Invalid water tile payload.");
    }
    const slope = data[cursor++];
    const flowX = data[cursor++];
    const flowZ = data[cursor++];
    const depth = data[cursor++];
    const corners: Corners = [
      data[cursor++],
      data[cursor++],
      data[cursor++],
      data[cursor++],
    ];
    const edgeCount = data[cursor++];
    if (
      (slope !== 0 && slope !== 1) ||
      Math.abs(flowX) > 1 ||
      Math.abs(flowZ) > 1 ||
      depth < 1 ||
      depth > GAME_CONSTANTS.water.depthPaletteShades.length ||
      edgeCount < 0 ||
      edgeCount > 2
    ) {
      throw new RangeError("Invalid water tile properties.");
    }
    const drops: WaterEdge[] = [];
    for (let edge = 0; edge < edgeCount; edge++) {
      if (cursor + 3 > end) throw new RangeError("Invalid water edge.");
      const neighborX = data[cursor++];
      const neighborZ = data[cursor++];
      const segmentCount = data[cursor++];
      if (
        !(
          (neighborX === x + 1 && neighborZ === z) ||
          (neighborX === x && neighborZ === z + 1)
        ) ||
        segmentCount < 1 ||
        segmentCount > 2 ||
        cursor + segmentCount * 6 > end
      ) {
        throw new RangeError("Invalid water edge segments.");
      }
      const segments: DropSegment[] = [];
      for (let segment = 0; segment < segmentCount; segment++) {
        const startNumerator = data[cursor++];
        const startDenominator = data[cursor++];
        const endNumerator = data[cursor++];
        const endDenominator = data[cursor++];
        const ownIsHigher = data[cursor++];
        const waterfall = data[cursor++];
        const start = startNumerator / startDenominator;
        const finish = endNumerator / endDenominator;
        if (
          startDenominator <= 0 ||
          endDenominator <= 0 ||
          start < 0 ||
          finish > 1 ||
          start >= finish ||
          (ownIsHigher !== 0 && ownIsHigher !== 1) ||
          (waterfall !== 0 && waterfall !== 1)
        ) {
          throw new RangeError("Invalid water drop segment.");
        }
        segments.push({
          start,
          end: finish,
          ownIsHigher: ownIsHigher === 1,
          waterfall: waterfall === 1,
        });
      }
      drops.push({ x: neighborX, z: neighborZ, segments });
    }
    if (cursor !== end) throw new RangeError("Unexpected water tile data.");
    tiles.set(key(x, z), { x, z, flowX, flowZ, depth, corners, drops });
  }
  return tiles;
}

function hasDrop(tile: WaterTile, neighbor: WaterTile): boolean {
  return (
    tile.drops.some((edge) => edge.x === neighbor.x && edge.z === neighbor.z) ||
    neighbor.drops.some((edge) => edge.x === tile.x && edge.z === tile.z)
  );
}

export function buildWaterGeometry(
  terrain: TerrainGeometry,
  data: Int32Array,
  cx: number,
  cz: number,
  bounds: WorldBounds,
  allowShoreOverlay: (x: number, z: number) => boolean = () => true,
  neighborTerrain: NeighborTile = () => undefined,
): WaterGeometry {
  const tiles = parseWaterTiles(data);
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const waterMask = new Uint8Array(Math.ceil((side * side) / 8));
  const meters = GAME_CONSTANTS.grid.metersPerTile;
  const heightStep = GAME_CONSTANTS.terrain.heightStepMeters;
  const offset = GAME_CONSTANTS.water.surfaceOffsetMeters;
  const pixelMeters = GAME_CONSTANTS.grid.metersPerPixel;
  const depthBase = GAME_CONSTANTS.water.depthPaletteShades.length + 1;
  const originX = cx * side;
  const originZ = cz * side;
  const neighbors = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ] as const;
  const edgeCorners = [
    [
      [0, 3],
      [1, 2],
    ],
    [
      [1, 2],
      [0, 3],
    ],
    [
      [3, 2],
      [0, 1],
    ],
    [
      [0, 1],
      [3, 2],
    ],
  ] as const;

  const addVertex = (
    x: number,
    y: number,
    z: number,
    u: number,
    v: number,
    color: readonly [number, number, number, number],
  ): void => {
    positions.push(x, y, z);
    uvs.push(u, v);
    colors.push(...color);
  };
  const addQuad = (base: number): void => {
    indices.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
  };

  const cornerDepth = (tile: WaterTile, corner: number): number => {
    const vertexX = tile.x + (corner === 1 || corner === 2 ? 1 : 0);
    const vertexZ = tile.z + (corner < 2 ? 1 : 0);
    const samples = [
      [vertexX - 1, vertexZ - 1],
      [vertexX, vertexZ - 1],
      [vertexX - 1, vertexZ],
      [vertexX, vertexZ],
    ].map(([x, z]) =>
      tiles.get(
        key(
          Math.max(bounds.minX, Math.min(bounds.maxX, x)),
          Math.max(bounds.minZ, Math.min(bounds.maxZ, z)),
        ),
      ),
    );
    const start = [1, 0, 2, 3][corner];
    // Each corner averages only its edge-connected water component.
    let visited = 1 << start;
    const pending = [start];
    while (pending.length > 0) {
      const index = pending.pop()!;
      const own = samples[index]!;
      for (const next of [index ^ 1, index ^ 2]) {
        const other = samples[next];
        if (
          !other ||
          (visited & (1 << next)) !== 0 ||
          (other !== own && hasDrop(own, other))
        )
          continue;
        visited |= 1 << next;
        pending.push(next);
      }
    }
    let sum = 0;
    let count = 0;
    for (let index = 0; index < samples.length; index++) {
      if ((visited & (1 << index)) !== 0) {
        sum += samples[index]!.depth;
        count++;
      }
    }
    return sum / count;
  };

  for (const tile of tiles.values()) {
    const x = tile.x - originX;
    const z = tile.z - originZ;
    if (x < 0 || x >= side || z < 0 || z >= side) continue;
    const tileIndex = z * side + x;
    waterMask[Math.floor(tileIndex / 8)] |= 1 << (tileIndex % 8);
    const terrainBase = tileIndex * cornersPerTile;
    const waterBase = positions.length / 3;
    let adjacentDepths = 0;
    neighbors.forEach(([dx, dz], index) => {
      const nx = tile.x + dx;
      const nz = tile.z + dz;
      const outside =
        nx < bounds.minX ||
        nx > bounds.maxX ||
        nz < bounds.minZ ||
        nz > bounds.maxZ;
      const neighbor = tiles.get(key(nx, nz));
      const depth = outside
        ? tile.depth
        : neighbor && !hasDrop(tile, neighbor)
          ? neighbor.depth
          : 0;
      adjacentDepths += depth * depthBase ** index;
      if (!outside && !neighbor && allowShoreOverlay(nx, nz)) {
        const lx = nx - originX;
        const lz = nz - originZ;
        const neighborCorners =
          lx >= 0 && lx < side && lz >= 0 && lz < side
            ? Array.from(
                { length: cornersPerTile },
                (_, corner) =>
                  terrain.positions[
                    ((lz * side + lx) * cornersPerTile + corner) * 3 + 1
                  ] / heightStep,
              )
            : neighborTerrain(lx, lz);
        const [own, other] = edgeCorners[index];
        if (
          neighborCorners &&
          own.every(
            (corner, i) => tile.corners[corner] === neighborCorners[other[i]],
          )
        )
          adjacentDepths += depthBase ** (neighbors.length + index);
      }
    });
    const localCorners = [
      [x, z + 1],
      [x + 1, z + 1],
      [x + 1, z],
      [x, z],
    ];
    for (let corner = 0; corner < cornersPerTile; corner++) {
      const source = (terrainBase + corner) * 3;
      const [u, v] = localCorners[corner];
      addVertex(
        terrain.positions[source],
        terrain.positions[source + 1] + offset,
        terrain.positions[source + 2],
        u,
        v,
        [cornerDepth(tile, corner), tile.flowX, tile.flowZ, adjacentDepths],
      );
    }
    for (let index = 0; index < 6; index++) {
      indices.push(
        waterBase + terrain.indices[tileIndex * 6 + index] - terrainBase,
      );
    }

    for (const edge of tile.drops) {
      const neighbor = tiles.get(key(edge.x, edge.z));
      if (!neighbor)
        throw new Error("Water drop neighbor is missing from the halo.");
      const north = edge.z === tile.z + 1;
      const own = north
        ? [tile.corners[0], tile.corners[1]]
        : [tile.corners[1], tile.corners[2]];
      const other = north
        ? [neighbor.corners[3], neighbor.corners[2]]
        : [neighbor.corners[0], neighbor.corners[3]];
      const point = (t: number): [number, number] =>
        north
          ? [(x + t) * meters, (z + 1) * meters]
          : [(x + 1) * meters, (z + 1 - t) * meters];
      const height = (values: number[], t: number) =>
        (values[0] + (values[1] - values[0]) * t) * heightStep + offset;
      for (const segment of edge.segments) {
        const high = segment.ownIsHigher ? own : other;
        const low = segment.ownIsHigher ? other : own;
        const [x0, z0] = point(segment.start);
        const [x1, z1] = point(segment.end);
        const high0 = height(high, segment.start);
        const low0 = height(low, segment.start);
        const high1 = height(high, segment.end);
        const low1 = height(low, segment.end);
        const base = positions.length / 3;
        const dropColor: [number, number, number, number] = [
          segment.waterfall ? -2 : -1,
          0,
          0,
          0,
        ];
        addVertex(
          x0,
          high0,
          z0,
          segment.start * side,
          high0 / pixelMeters,
          dropColor,
        );
        addVertex(
          x0,
          low0,
          z0,
          segment.start * side,
          low0 / pixelMeters,
          dropColor,
        );
        addVertex(
          x1,
          high1,
          z1,
          segment.end * side,
          high1 / pixelMeters,
          dropColor,
        );
        addVertex(
          x1,
          low1,
          z1,
          segment.end * side,
          low1 / pixelMeters,
          dropColor,
        );
        addQuad(base);

        if (!segment.waterfall) continue;
        const count = GAME_CONSTANTS.water.sprayParticlesPerWaterfall;
        const size = GAME_CONSTANTS.water.spraySizePixels * pixelMeters;
        const direction = segment.ownIsHigher ? 1 : -1;
        for (let particle = 0; particle < count; particle++) {
          const t =
            segment.start +
            ((segment.end - segment.start) * (particle + 1)) / (count + 1);
          const [px, pz] = point(t);
          const py = height(low, t) + offset;
          const spray: [number, number, number, number] = [
            -3,
            particle / count,
            north ? 0 : direction,
            north ? direction : 0,
          ];
          const particleBase = positions.length / 3;
          addVertex(px - size / 2, py, pz - size / 2, 0, 0, spray);
          addVertex(px - size / 2, py, pz + size / 2, 0, 1, spray);
          addVertex(px + size / 2, py, pz - size / 2, 1, 0, spray);
          addVertex(px + size / 2, py, pz + size / 2, 1, 1, spray);
          addQuad(particleBase);
        }
      }
    }
  }
  const shoreNeighbors = [
    [-1, 0, [0, 3], [1, 2]],
    [1, 0, [1, 2], [0, 3]],
    [0, -1, [3, 2], [0, 1]],
    [0, 1, [0, 1], [3, 2]],
    [-1, -1, [3], [1]],
    [1, -1, [2], [0]],
    [-1, 1, [0], [2]],
    [1, 1, [1], [3]],
  ] as const;
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      const tx = originX + x;
      const tz = originZ + z;
      if (
        tx < bounds.minX ||
        tx > bounds.maxX ||
        tz < bounds.minZ ||
        tz > bounds.maxZ ||
        tiles.has(key(tx, tz)) ||
        !allowShoreOverlay(tx, tz)
      )
        continue;
      const tileIndex = z * side + x;
      const terrainBase = tileIndex * cornersPerTile;
      let mask = 0;
      for (let i = 0; i < shoreNeighbors.length; i++) {
        const [dx, dz, ownCorners, otherCorners] = shoreNeighbors[i];
        const neighbor = tiles.get(key(tx + dx, tz + dz));
        if (
          neighbor &&
          ownCorners.every(
            (corner, index) =>
              terrain.positions[(terrainBase + corner) * 3 + 1] ===
              neighbor.corners[otherCorners[index]] * heightStep,
          )
        )
          mask |= 1 << i;
      }
      if (mask === 0) continue;
      const base = positions.length / 3;
      const localCorners = [
        [x, z + 1],
        [x + 1, z + 1],
        [x + 1, z],
        [x, z],
      ];
      for (let corner = 0; corner < cornersPerTile; corner++) {
        const source = (terrainBase + corner) * 3;
        const [u, v] = localCorners[corner];
        addVertex(
          terrain.positions[source],
          terrain.positions[source + 1] + offset,
          terrain.positions[source + 2],
          u,
          v,
          [0, mask, 0, 0],
        );
      }
      for (let index = 0; index < 6; index++) {
        indices.push(
          base + terrain.indices[tileIndex * 6 + index] - terrainBase,
        );
      }
    }
  }
  if (positions.length / 3 > 65535)
    throw new RangeError("Water mesh exceeds the index limit.");
  return {
    positions: Float32Array.from(positions),
    uvs: Float32Array.from(uvs),
    colors: Float32Array.from(colors),
    indices: Uint16Array.from(indices),
    waterMask,
  };
}
