/** Web Worker that stores chunk data and builds terrain and water geometry on request. */
import init, {
  decodeTerrainHeights,
  decodeTerrainWallMetadata,
  decodeTerrainSurfaces,
  decodeVegetationSuppression,
  decodeRoadRenderTiles,
  decodeRoadRenderPieces,
  roadRenderMergeSeams,
  roadRenderLaneLayouts,
  WaterRenderWorld,
} from "../../../../packages/sim-core/pkg/sim_core.js";
import { GAME_CONSTANTS, type EdgeSide } from "@vgdev/shared";
import { buildTerrainGeometry, type NeighborTile } from "./terrain-geometry";
import { buildWaterGeometry } from "./water-geometry";
import { composeChunkTerrainTexture } from "../render/terrain-texture";
import type { WallContext } from "./wall-geometry";
import type { MeshRequest, MeshResponse } from "./mesh-protocol";
import {
  buildRoadGeometry,
  parseRoadRenderLaneLayouts,
  parseRoadRenderPlacements,
  parseRoadRenderSeams,
  type RoadRenderPlacement,
} from "./road-geometry";
import { buildBridgeGeometry, parseBridgeRenderParts } from "./bridge-geometry";

type WorkerScope = typeof globalThis & {
  postMessage(message: MeshResponse, transfer?: Transferable[]): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<MeshRequest>) => void,
  ): void;
};

const scope = globalThis as WorkerScope;
const ready = init();
interface MeshChunk {
  heights: Int16Array;
  surfaces: Uint8Array;
  edges: Uint8Array;
  waterMask: Uint8Array;
  vegetationSuppression: Uint8Array;
  buildingMask: Uint8Array;
  edgeOverrides: Map<number, number>;
  roadTiles: string[];
  roads: RoadRenderPlacement[];
}
const chunks = new Map<string, MeshChunk>();
const roadTileCounts = new Map<string, number>();
const key = (cx: number, cz: number) => `${cx},${cz}`;
const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
let waterWorld: WaterRenderWorld | undefined;
let bounds: Extract<MeshRequest, { t: "configure" }>["bounds"] | undefined;
let terrainTexture: Extract<MeshRequest, { t: "configure" }>["terrainTexture"];
let seaLevelSteps: number | undefined;

function updateRoadTiles(tiles: readonly string[], delta: 1 | -1): void {
  for (const tile of tiles) {
    const count = (roadTileCounts.get(tile) ?? 0) + delta;
    if (count === 0) roadTileCounts.delete(tile);
    else roadTileCounts.set(tile, count);
  }
}

scope.addEventListener("message", (event) => {
  void handle(event.data);
});

async function handle(message: MeshRequest): Promise<void> {
  try {
    await ready;
    if (message.t === "configure") {
      if (waterWorld) throw new Error("Mesh worker was already configured.");
      bounds = message.bounds;
      terrainTexture = message.terrainTexture;
      seaLevelSteps = message.seaLevelSteps;
      waterWorld = new WaterRenderWorld(
        bounds.minX,
        bounds.minZ,
        bounds.maxX,
        bounds.maxZ,
      );
      return;
    }
    if (!waterWorld || !bounds)
      throw new Error("Mesh worker is not configured.");
    if (message.t === "store") {
      const encoded = new Uint8Array(message.buffer);
      const metadata = decodeTerrainWallMetadata(encoded);
      const roads = decodeRoadRenderTiles(message.cx, message.cz, encoded);
      const roadTiles: string[] = [];
      for (let index = 0; index < roads.length; index += 2)
        roadTiles.push(key(roads[index], roads[index + 1]));
      const tileCount = side * side;
      const maskBytes = Math.ceil(
        tileCount / (Uint8Array.BYTES_PER_ELEMENT * 8),
      );
      if (message.buildingMask.byteLength !== maskBytes)
        throw new Error("Invalid building occupancy mask.");
      const buildingMask = new Uint8Array(message.buildingMask);
      waterWorld.storeChunk(message.cx, message.cz, encoded, buildingMask);
      const overrideCount = metadata[tileCount + maskBytes];
      const edgeOverrides = new Map<number, number>();
      for (let index = 0; index < overrideCount; index++) {
        const offset = tileCount + maskBytes + 1 + index * 3;
        edgeOverrides.set(
          metadata[offset] * GAME_CONSTANTS.edge.sidesPerTile +
            metadata[offset + 1],
          metadata[offset + 2],
        );
      }
      const chunkKey = key(message.cx, message.cz);
      const previous = chunks.get(chunkKey);
      if (previous) updateRoadTiles(previous.roadTiles, -1);
      updateRoadTiles(roadTiles, 1);
      chunks.set(chunkKey, {
        heights: decodeTerrainHeights(encoded),
        surfaces: decodeTerrainSurfaces(encoded),
        edges: Uint8Array.from(metadata.slice(0, tileCount)),
        waterMask: Uint8Array.from(
          metadata.slice(tileCount, tileCount + maskBytes),
        ),
        vegetationSuppression: decodeVegetationSuppression(encoded),
        buildingMask,
        edgeOverrides,
        roadTiles,
        roads: parseRoadRenderPlacements(
          decodeRoadRenderPieces(message.cx, message.cz, encoded),
        ),
      });
      return;
    }
    if (message.t === "remove") {
      waterWorld.removeChunk(message.cx, message.cz);
      const previous = chunks.get(key(message.cx, message.cz));
      if (previous) updateRoadTiles(previous.roadTiles, -1);
      chunks.delete(key(message.cx, message.cz));
      return;
    }
    const chunk = chunks.get(key(message.cx, message.cz));
    if (!chunk) {
      throw new Error(`Terrain chunk ${message.cx},${message.cz} is missing.`);
    }
    const neighborTerrain: NeighborTile = (x, z) => {
      const dx = Math.floor(x / side);
      const dz = Math.floor(z / side);
      const adjacent = chunks.get(key(message.cx + dx, message.cz + dz));
      if (!adjacent) return undefined;
      const localX = x - dx * side;
      const localZ = z - dz * side;
      const start =
        (localZ * side + localX) * GAME_CONSTANTS.terrain.cornersPerTile;
      return [
        adjacent.heights[start],
        adjacent.heights[start + 1],
        adjacent.heights[start + 2],
        adjacent.heights[start + 3],
      ];
    };
    const terrainHeight = (x: number, z: number) => {
      const terrainChunkX = Math.floor(x / side);
      const terrainChunkZ = Math.floor(z / side);
      const terrainChunk = chunks.get(key(terrainChunkX, terrainChunkZ));
      if (!terrainChunk) return undefined;
      const localX = x - terrainChunkX * side;
      const localZ = z - terrainChunkZ * side;
      const start =
        (localZ * side + localX) * GAME_CONSTANTS.terrain.cornersPerTile;
      const end = start + GAME_CONSTANTS.terrain.cornersPerTile;
      return Math.max(...terrainChunk.heights.subarray(start, end));
    };
    const edgeOffsets: Record<
      EdgeSide,
      readonly [dx: number, dz: number, opposite: EdgeSide]
    > = {
      north: [0, 1, "south"],
      east: [1, 0, "west"],
      south: [0, -1, "north"],
      west: [-1, 0, "east"],
    };
    const metadataAt = (x: number, z: number) => {
      const dx = Math.floor(x / side);
      const dz = Math.floor(z / side);
      const adjacent = chunks.get(key(message.cx + dx, message.cz + dz));
      if (!adjacent) return undefined;
      const localX = x - dx * side;
      const localZ = z - dz * side;
      const index = localZ * side + localX;
      const bitIndex = index;
      return {
        adjacent,
        index,
        edgeFlags: adjacent.edges[index],
        hasRoad: roadTileCounts.has(
          key(message.cx * side + x, message.cz * side + z),
        ),
        hasBuilding:
          (adjacent.buildingMask[
            Math.floor(bitIndex / (Uint8Array.BYTES_PER_ELEMENT * 8))
          ] &
            (1 << (bitIndex % (Uint8Array.BYTES_PER_ELEMENT * 8)))) !==
          0,
        isWater:
          (adjacent.waterMask[
            Math.floor(bitIndex / (Uint8Array.BYTES_PER_ELEMENT * 8))
          ] &
            (1 << (bitIndex % (Uint8Array.BYTES_PER_ELEMENT * 8)))) !==
          0,
      };
    };
    const wallContext: WallContext = (x, z, direction) => {
      const [dx, dz, opposite] = edgeOffsets[direction];
      const own = metadataAt(x, z);
      const other = metadataAt(x + dx, z + dz);
      const edgeIndex = GAME_CONSTANTS.edge[direction];
      const oppositeIndex = GAME_CONSTANTS.edge[opposite];
      const bits = GAME_CONSTANTS.terrain.edgeBitsPerSide;
      const mask = (1 << bits) - 1;
      const ownKind = own
        ? (own.edgeFlags >> (edgeIndex * bits)) & mask
        : GAME_CONSTANTS.terrain.edgeNone;
      const otherKind = other
        ? (other.edgeFlags >> (oppositeIndex * bits)) & mask
        : GAME_CONSTANTS.terrain.edgeNone;
      const ownOverride = own?.adjacent.edgeOverrides.get(
        own.index * GAME_CONSTANTS.edge.sidesPerTile + edgeIndex,
      );
      const otherOverride = other?.adjacent.edgeOverrides.get(
        other.index * GAME_CONSTANTS.edge.sidesPerTile + oppositeIndex,
      );
      const overrideValue = ownOverride ?? otherOverride;
      const override =
        overrideValue === GAME_CONSTANTS.edge.overrideRetainingWall
          ? "retaining_wall"
          : overrideValue === GAME_CONSTANTS.edge.overrideCliff
            ? "cliff"
            : overrideValue === GAME_CONSTANTS.edge.overrideQuay
              ? "quay"
              : undefined;
      return {
        edgeFlag:
          ownKind !== GAME_CONSTANTS.terrain.edgeNone ? ownKind : otherKind,
        isWater: Boolean(own?.isWater || other?.isWater),
        hasRoad: Boolean(own?.hasRoad || other?.hasRoad),
        hasBuilding: Boolean(own?.hasBuilding || other?.hasBuilding),
        override,
      };
    };
    const geometry = buildTerrainGeometry(
      chunk.heights,
      chunk.surfaces,
      message.cx,
      message.cz,
      neighborTerrain,
      (x, z) => {
        const dx = Math.floor(x / side);
        const dz = Math.floor(z / side);
        const adjacent = chunks.get(key(message.cx + dx, message.cz + dz));
        if (!adjacent) return undefined;
        const localX = x - dx * side;
        const localZ = z - dz * side;
        return adjacent.surfaces[localZ * side + localX];
      },
      seaLevelSteps,
      wallContext,
    );
    const water = buildWaterGeometry(
      geometry,
      waterWorld.getWaterChunk(message.cx, message.cz),
      message.cx,
      message.cz,
      bounds,
      undefined,
      neighborTerrain,
    );
    geometry.vegetationSuppression = chunk.vegetationSuppression.slice();
    // Roads and bridges (including the tiles under a bridge span) never carry trees.
    for (let z = 0; z < side; z++) {
      for (let x = 0; x < side; x++) {
        if (
          !roadTileCounts.has(key(message.cx * side + x, message.cz * side + z))
        )
          continue;
        const index = z * side + x;
        geometry.vegetationSuppression[index >>> 3] |= 1 << (index % 8);
      }
    }
    const roads: RoadRenderPlacement[] = [];
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const neighbor = chunks.get(key(message.cx + dx, message.cz + dz));
        if (neighbor) roads.push(...neighbor.roads);
      }
    }
    const serializedRoads = JSON.stringify(roads);
    const seams = parseRoadRenderSeams(roadRenderMergeSeams(serializedRoads));
    const layouts = parseRoadRenderLaneLayouts(
      roadRenderLaneLayouts(serializedRoads),
    );
    geometry.roads = buildRoadGeometry(
      roads,
      message.cx,
      message.cz,
      seams,
      "ground",
      layouts,
      terrainHeight,
      {
        flatTerrainSteps: (x, z) => {
          const terrainChunk = chunks.get(
            key(Math.floor(x / side), Math.floor(z / side)),
          );
          if (!terrainChunk) return undefined;
          const start =
            ((z - Math.floor(z / side) * side) * side +
              x -
              Math.floor(x / side) * side) *
            GAME_CONSTANTS.terrain.cornersPerTile;
          const corners = terrainChunk.heights.subarray(
            start,
            start + GAME_CONSTANTS.terrain.cornersPerTile,
          );
          return corners.every((height) => height === corners[0])
            ? corners[0]
            : undefined;
        },
        blocked: (x, z) => {
          const metadata = metadataAt(
            x - message.cx * side,
            z - message.cz * side,
          );
          return !metadata || metadata.hasBuilding || metadata.isWater;
        },
      },
    );
    const bridgeBuffers: Transferable[] = [];
    if (
      roads.some(
        (road) =>
          (road.flags & GAME_CONSTANTS.roads.bridgeFlag) !== 0 &&
          Math.floor(road.x / side) === message.cx &&
          Math.floor(road.z / side) === message.cz,
      )
    ) {
      geometry.bridges = buildBridgeGeometry(
        roads,
        message.cx,
        message.cz,
        seams,
        parseBridgeRenderParts(
          waterWorld.getBridgeParts(message.cx, message.cz),
        ),
        layouts,
        terrainHeight,
      );
      const { surface, structure } = geometry.bridges;
      bridgeBuffers.push(
        surface.positions.buffer,
        surface.normals.buffer,
        surface.uvs.buffer,
        surface.textureIndices.buffer,
        surface.indices.buffer,
        surface.medianBarrier.positions.buffer,
        surface.medianBarrier.normals.buffer,
        surface.medianBarrier.uvs.buffer,
        surface.medianBarrier.colors.buffer,
        surface.medianBarrier.indices.buffer,
        structure.positions.buffer,
        structure.normals.buffer,
        structure.uvs.buffer,
        structure.colors.buffer,
        structure.indices.buffer,
      );
    }
    // Geometry-only consumers (road goldens) do not load terrain art.
    const textureStart = performance.now();
    const texture =
      terrainTexture &&
      composeChunkTerrainTexture(
        terrainTexture.art,
        geometry,
        message.cx,
        message.cz,
        terrainTexture.seed,
      );
    const textureMs = texture ? performance.now() - textureStart : 0;
    scope.postMessage(
      {
        t: "mesh",
        requestId: message.requestId,
        geometry,
        water,
        texture,
        textureMs,
      },
      [
        ...(texture ? [texture.pixels.buffer] : []),
        geometry.positions.buffer,
        geometry.normals.buffer,
        geometry.uvs.buffer,
        geometry.indices.buffer,
        geometry.surfaceHalo.buffer,
        geometry.lightingBands.buffer,
        geometry.vegetationSuppression.buffer,
        geometry.walls.positions.buffer,
        geometry.walls.normals.buffer,
        geometry.walls.uvs.buffer,
        geometry.walls.colors.buffer,
        geometry.walls.indices.buffer,
        geometry.roads.positions.buffer,
        geometry.roads.normals.buffer,
        geometry.roads.uvs.buffer,
        geometry.roads.textureIndices.buffer,
        geometry.roads.indices.buffer,
        geometry.roads.medianBarrier.positions.buffer,
        geometry.roads.medianBarrier.normals.buffer,
        geometry.roads.medianBarrier.uvs.buffer,
        geometry.roads.medianBarrier.colors.buffer,
        geometry.roads.medianBarrier.indices.buffer,
        ...bridgeBuffers,
        water.positions.buffer,
        water.uvs.buffer,
        water.colors.buffer,
        water.indices.buffer,
        water.waterMask.buffer,
      ],
    );
  } catch (error) {
    scope.postMessage({
      t: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
