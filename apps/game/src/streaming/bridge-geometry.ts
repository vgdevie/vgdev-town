/** Builds bridge decks, rails and columns and finds unconnected bridge ends. */
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import {
  GAME_CONSTANTS,
  connectorLanePoint,
  type RoadConnector,
  type RoadSide,
} from "@vgdev/shared";
import {
  buildRoadGeometry,
  groupRoadWallGeometry,
  type RoadGeometry,
  type RoadRenderLaneLayout,
  type RoadRenderPlacement,
  type RoadRenderSeam,
  type RoadWallGeometry,
  roadLevelMaskForPlacement,
  roadPieceForPlacement,
} from "./road-geometry";

export interface BridgeRenderParts {
  piers: {
    x: number;
    z: number;
    deckX: number;
    deckZ: number;
    bottomSteps: number;
    topSteps: number;
    column: boolean;
    beam: boolean;
  }[];
  abutments: {
    x: number;
    z: number;
    dx: number;
    dz: number;
    groundSteps: number;
    deckSteps: number;
  }[];
}

export interface BridgeGeometry {
  surface: RoadGeometry;
  structure: RoadWallGeometry;
}

export interface UnconnectedBridgeEnd {
  placement: RoadRenderPlacement;
  connector: RoadConnector;
}

const oppositeSide: Record<RoadSide, RoadSide> = {
  north: "south",
  east: "west",
  south: "north",
  west: "east",
};

function bridgeConnectorKey(
  placement: RoadRenderPlacement,
  connector: RoadConnector,
): string {
  const piece = roadPieceForPlacement(placement);
  const point = connectorLanePoint(connector, piece.footprint, undefined);
  const tilePixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
  return [
    placement.x * tilePixels + point.x,
    (placement.z + 1) * tilePixels - point.z,
    placement.baseHeight + connector.heightSteps,
  ].join(":");
}

export function findUnconnectedBridgeEnds(
  placements: readonly RoadRenderPlacement[],
): UnconnectedBridgeEnd[] {
  const connectors = placements.flatMap((placement) =>
    roadPieceForPlacement(placement).connectors.map((connector) => ({
      placement,
      connector,
      key: bridgeConnectorKey(placement, connector),
    })),
  );
  return connectors
    .filter(({ placement, connector, key }) => {
      if (!(placement.flags & GAME_CONSTANTS.roads.bridgeFlag)) return false;
      return !connectors.some(
        (other) =>
          other.placement !== placement &&
          other.key === key &&
          other.connector.side === oppositeSide[connector.side],
      );
    })
    .map(({ placement, connector }) => ({ placement, connector }));
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Bridge render data contains an invalid object.");
  return value as Record<string, unknown>;
}

function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error("Bridge render data contains an invalid number.");
  return value;
}

export function parseBridgeRenderParts(serialized: string): BridgeRenderParts {
  const data = object(JSON.parse(serialized));
  if (!Array.isArray(data.piers) || !Array.isArray(data.abutments))
    throw new Error("Bridge render data contains invalid parts.");
  return {
    piers: data.piers.map((value: unknown) => {
      const pier = object(value);
      if (typeof pier.beam !== "boolean" || typeof pier.column !== "boolean")
        throw new Error("Bridge pier contains an invalid structure flag.");
      return {
        x: number(pier.x),
        z: number(pier.z),
        deckX: number(pier.deckX),
        deckZ: number(pier.deckZ),
        bottomSteps: number(pier.bottomSteps),
        topSteps: number(pier.topSteps),
        column: pier.column,
        beam: pier.beam,
      };
    }),
    abutments: data.abutments.map((value: unknown) => {
      const end = object(value);
      const dx = number(end.dx);
      const dz = number(end.dz);
      if (Math.abs(dx) + Math.abs(dz) !== 1)
        throw new Error("Bridge abutment direction must be cardinal.");
      return {
        x: number(end.x),
        z: number(end.z),
        dx,
        dz,
        groundSteps: number(end.groundSteps),
        deckSteps: number(end.deckSteps),
      };
    }),
  };
}

type Point = readonly [number, number, number];

export function buildBridgeGeometry(
  placements: readonly RoadRenderPlacement[],
  cx: number,
  cz: number,
  seams: readonly RoadRenderSeam[],
  parts: BridgeRenderParts,
  layouts: readonly RoadRenderLaneLayout[] = [],
  terrainHeight?: (x: number, z: number) => number | undefined,
): BridgeGeometry {
  const surface = buildRoadGeometry(
    placements,
    cx,
    cz,
    seams,
    "bridge",
    layouts,
    terrainHeight,
  );
  const positions: number[] = [];
  const indices: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const triangleMasks: number[] = [];
  let activeLevelMask = 0;
  const { grid, terrain, roads } = GAME_CONSTANTS;
  const thickness = terrain.heightStepMeters * roads.bridgeSlabThicknessSteps;
  const railWidth = roads.bridgeRailWidthPixels * grid.metersPerPixel;
  const railHeight = roads.bridgeRailHeightPixels * grid.metersPerPixel;
  const pierWidth = roads.bridgePierWidthPixels * grid.metersPerPixel;
  const beamHeight = roads.bridgeBeamHeightPixels * grid.metersPerPixel;
  const addFace = (points: readonly Point[]) => {
    if (activeLevelMask === 0)
      throw new Error("Bridge face is missing its road level.");
    const first = positions.length / 3;
    for (const [x, y, z] of points) {
      positions.push(x, y, z);
      uvs.push((x + z) / grid.metersPerTile, y / terrain.heightStepMeters);
      colors.push(...terrain.wallCliffTint, 1);
    }
    for (let index = 1; index < points.length - 1; index++) {
      indices.push(first, first + index, first + index + 1);
      triangleMasks.push(activeLevelMask);
    }
  };
  const addBox = (min: Point, max: Point) => {
    const [x0, y0, z0] = min;
    const [x1, y1, z1] = max;
    if (y1 <= y0) return;
    addFace([
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y1, z0],
      [x0, y1, z0],
    ]);
    addFace([
      [x1, y0, z1],
      [x0, y0, z1],
      [x0, y1, z1],
      [x1, y1, z1],
    ]);
    addFace([
      [x0, y0, z1],
      [x0, y0, z0],
      [x0, y1, z0],
      [x0, y1, z1],
    ]);
    addFace([
      [x1, y0, z0],
      [x1, y0, z1],
      [x1, y1, z1],
      [x1, y1, z0],
    ]);
    addFace([
      [x0, y1, z0],
      [x1, y1, z0],
      [x1, y1, z1],
      [x0, y1, z1],
    ]);
    addFace([
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y0, z0],
      [x0, y0, z0],
    ]);
  };
  const addRail = (first: Point, second: Point) => {
    const [x0, y0, z0] = first;
    const [x1, y1, z1] = second;
    const dx = x1 - x0;
    const dz = z1 - z0;
    const length = Math.hypot(dx, dz);
    const nx = (-dz / length) * railWidth;
    const nz = (dx / length) * railWidth;
    addFace([
      [x0, y0, z0],
      [x1, y1, z1],
      [x1, y1 + railHeight, z1],
      [x0, y0 + railHeight, z0],
    ]);
    addFace([
      [x1 + nx, y1, z1 + nz],
      [x0 + nx, y0, z0 + nz],
      [x0 + nx, y0 + railHeight, z0 + nz],
      [x1 + nx, y1 + railHeight, z1 + nz],
    ]);
    addFace([
      [x0, y0 + railHeight, z0],
      [x1, y1 + railHeight, z1],
      [x1 + nx, y1 + railHeight, z1 + nz],
      [x0 + nx, y0 + railHeight, z0 + nz],
    ]);
    addFace([
      [x0, y0, z0],
      [x0, y0 + railHeight, z0],
      [x0 + nx, y0 + railHeight, z0 + nz],
      [x0 + nx, y0, z0 + nz],
    ]);
    addFace([
      [x1 + nx, y1, z1 + nz],
      [x1 + nx, y1 + railHeight, z1 + nz],
      [x1, y1 + railHeight, z1],
      [x1, y1, z1],
    ]);
  };
  const edges = new Map<
    string,
    { first: Point; second: Point; count: number; levelMask: number }
  >();
  const vertex = (index: number): Point => [
    surface.positions[index * 3],
    surface.positions[index * 3 + 1],
    surface.positions[index * 3 + 2],
  ];
  for (const group of surface.levelGroups) {
    activeLevelMask = group.levelMask;
    for (
      let index = group.indexStart;
      index < group.indexStart + group.indexCount;
      index += 3
    ) {
      const points = [0, 1, 2].map((offset) =>
        vertex(surface.indices[index + offset]),
      );
      addFace(
        [points[2], points[1], points[0]].map(([x, y, z]): Point => [
          x,
          y - thickness,
          z,
        ]),
      );
      for (let edge = 0; edge < 3; edge++) {
        const first = points[edge];
        const second = points[(edge + 1) % 3];
        const key = [first.join(","), second.join(",")].sort().join(":");
        const existing = edges.get(key);
        if (existing) existing.count++;
        else
          edges.set(key, {
            first,
            second,
            count: 1,
            levelMask: group.levelMask,
          });
      }
    }
  }
  // Single-tile pieces rail every tile side without a connector, so turns,
  // T-junctions and dead ends close all their outer edges. Other pieces keep
  // rails along their travel axis.
  const railsAxisEdge = (
    road: RoadRenderPlacement,
    x: number,
    z: number,
    first: Point,
    second: Point,
  ): boolean => {
    const piece = roadPieceForPlacement(road);
    const alongTravelAxis =
      road.rotMirror & 1 ? first[2] === second[2] : first[0] === second[0];
    if (
      /\/diag/.test(road.id) ||
      piece.footprint.widthTiles !== 1 ||
      piece.footprint.heightTiles !== 1
    )
      return alongTravelAxis;
    const on = (value: number, line: number) =>
      Math.abs(value - line) <= roads.meshSurfaceOffsetMeters;
    const side: RoadSide | undefined =
      on(first[0], x) && on(second[0], x)
        ? "west"
        : on(first[0], x + grid.metersPerTile) &&
            on(second[0], x + grid.metersPerTile)
          ? "east"
          : on(first[2], z) && on(second[2], z)
            ? "south"
            : on(first[2], z + grid.metersPerTile) &&
                on(second[2], z + grid.metersPerTile)
              ? "north"
              : undefined;
    if (!side) return alongTravelAxis;
    return !piece.connectors.some((connector) => connector.side === side);
  };
  for (const { first, second, count, levelMask } of edges.values()) {
    if (count !== 1) continue;
    activeLevelMask = levelMask;
    addFace([
      second,
      first,
      [first[0], first[1] - thickness, first[2]],
      [second[0], second[1] - thickness, second[2]],
    ]);
    const midX = (first[0] + second[0]) / 2;
    const midZ = (first[2] + second[2]) / 2;
    const placement = placements.find((road) => {
      if (!(road.flags & roads.bridgeFlag)) return false;
      const x = (road.x - cx * grid.tilesPerChunkEdge) * grid.metersPerTile;
      const z = (road.z - cz * grid.tilesPerChunkEdge) * grid.metersPerTile;
      const midHeight =
        (first[1] + second[1]) / 2 - roads.meshSurfaceOffsetMeters;
      const base = road.baseHeight * terrain.heightStepMeters;
      return (
        midHeight >= base - roads.meshSurfaceOffsetMeters &&
        midHeight <=
          base + terrain.heightStepMeters + roads.meshSurfaceOffsetMeters &&
        midX >= x &&
        midX <= x + grid.metersPerTile &&
        midZ >= z &&
        midZ <= z + grid.metersPerTile &&
        (first[0] !== second[0] && first[2] !== second[2]
          ? /\/diag/.test(road.id)
          : !/\/diag$/.test(road.id) &&
            railsAxisEdge(road, x, z, first, second))
      );
    });
    if (!placement) continue;
    addRail(first, second);
  }
  const openEnds = findUnconnectedBridgeEnds(placements);
  for (const { placement, connector } of openEnds) {
    const piece = roadPieceForPlacement(placement);
    const width = piece.footprint.widthTiles;
    const height = piece.footprint.heightTiles;
    const minX =
      (placement.x - cx * grid.tilesPerChunkEdge) * grid.metersPerTile;
    const maxX = minX + width * grid.metersPerTile;
    const minZ =
      (placement.z + 1 - height - cz * grid.tilesPerChunkEdge) *
      grid.metersPerTile;
    const maxZ = minZ + height * grid.metersPerTile;
    const coordinate =
      connector.side === "north"
        ? (placement.z + 1 - cz * grid.tilesPerChunkEdge) * grid.metersPerTile
        : connector.side === "south"
          ? (placement.z + 1 - height - cz * grid.tilesPerChunkEdge) *
            grid.metersPerTile
          : connector.side === "east"
            ? (placement.x + width - cx * grid.tilesPerChunkEdge) *
              grid.metersPerTile
            : (placement.x - cx * grid.tilesPerChunkEdge) * grid.metersPerTile;
    const edgeHeight =
      (placement.baseHeight + connector.heightSteps) *
        terrain.heightStepMeters +
      roads.meshSurfaceOffsetMeters;
    for (const { first, second, count, levelMask } of edges.values()) {
      if (count !== 1) continue;
      const isNorthSouth =
        connector.side === "north" || connector.side === "south";
      const aligned = isNorthSouth
        ? Math.abs(first[2] - coordinate) <= roads.meshSurfaceOffsetMeters &&
          Math.abs(second[2] - coordinate) <= roads.meshSurfaceOffsetMeters &&
          (first[0] + second[0]) / 2 >= minX &&
          (first[0] + second[0]) / 2 <= maxX
        : Math.abs(first[0] - coordinate) <= roads.meshSurfaceOffsetMeters &&
          Math.abs(second[0] - coordinate) <= roads.meshSurfaceOffsetMeters &&
          (first[2] + second[2]) / 2 >= minZ &&
          (first[2] + second[2]) / 2 <= maxZ;
      if (
        aligned &&
        Math.abs(first[1] - edgeHeight) <= roads.meshSurfaceOffsetMeters &&
        Math.abs(second[1] - edgeHeight) <= roads.meshSurfaceOffsetMeters
      ) {
        activeLevelMask = levelMask;
        addRail(first, second);
      }
    }
  }
  const supportLevelMask = (
    x: number,
    z: number,
    steps: number,
    middle: boolean,
  ): number => {
    const placement = placements.find((road) => {
      if (!(road.flags & roads.bridgeFlag) || road.x !== x || road.z !== z)
        return false;
      const heights = roadPieceForPlacement(road).connectors.map(
        (connector) => road.baseHeight + connector.heightSteps,
      );
      return middle
        ? (Math.min(...heights) + Math.max(...heights)) / 2 === steps
        : heights.includes(steps);
    });
    if (!placement)
      throw new Error(`Bridge support at ${x},${z} has no matching deck.`);
    const terrainSteps = terrainHeight?.(x, z);
    if (terrainHeight && terrainSteps === undefined)
      throw new Error(`Road level is missing terrain height at ${x},${z}.`);
    return roadLevelMaskForPlacement(
      placement,
      terrainSteps ?? placement.baseHeight,
    );
  };
  const center = (x: number, z: number): [number, number] => [
    (x - cx * grid.tilesPerChunkEdge + 0.5) * grid.metersPerTile,
    (z - cz * grid.tilesPerChunkEdge + 0.5) * grid.metersPerTile,
  ];
  const sideOffset: Record<RoadSide, readonly [number, number]> = {
    north: [0, 1],
    east: [1, 0],
    south: [0, -1],
    west: [-1, 0],
  };
  // A diagonal deck crosses a corner of its tile, so its column stands on the
  // deck axis: the lane midpoint of its own tile or, past a connector, of the
  // next diagonal tile of the run.
  const diagonalPierCenter = (
    pier: BridgeRenderParts["piers"][number],
  ): [number, number] | undefined => {
    const deck = placements.find((road) => {
      if (
        !(road.flags & roads.bridgeFlag) ||
        road.x !== pier.deckX ||
        road.z !== pier.deckZ
      )
        return false;
      const piece = roadPieceForPlacement(road);
      const heights = piece.connectors.map(
        (connector) => road.baseHeight + connector.heightSteps,
      );
      return (
        (piece.shape === "diag" || piece.shape === "diag_in") &&
        (Math.min(...heights) + Math.max(...heights)) / 2 === pier.topSteps
      );
    });
    if (!deck) return undefined;
    const piece = roadPieceForPlacement(deck);
    const tilePixels = grid.texturePixelsPerTile;
    const points = piece.connectors.map((connector) => {
      const point = connectorLanePoint(connector, piece.footprint, undefined);
      return {
        side: connector.side,
        x:
          (deck.x - cx * grid.tilesPerChunkEdge + point.x / tilePixels) *
          grid.metersPerTile,
        z:
          (deck.z + 1 - cz * grid.tilesPerChunkEdge - point.z / tilePixels) *
          grid.metersPerTile,
      };
    });
    const midX =
      points.reduce((sum, point) => sum + point.x, 0) / points.length;
    const midZ =
      points.reduce((sum, point) => sum + point.z, 0) / points.length;
    if (pier.x === pier.deckX && pier.z === pier.deckZ) return [midX, midZ];
    const toward = points.find(
      ({ side }) =>
        deck.x + sideOffset[side][0] === pier.x &&
        deck.z + sideOffset[side][1] === pier.z,
    );
    if (!toward)
      throw new Error(
        `Diagonal bridge pier at ${pier.x},${pier.z} is off its deck axis.`,
      );
    return [2 * toward.x - midX, 2 * toward.z - midZ];
  };
  for (const pier of parts.piers) {
    activeLevelMask = supportLevelMask(
      pier.deckX,
      pier.deckZ,
      pier.topSteps,
      true,
    );
    const [x, z] = diagonalPierCenter(pier) ?? center(pier.x, pier.z);
    const [deckX, deckZ] = center(pier.deckX, pier.deckZ);
    const top =
      pier.topSteps * terrain.heightStepMeters +
      roads.meshSurfaceOffsetMeters -
      thickness;
    if (pier.column)
      addBox(
        [
          x - pierWidth / 2,
          pier.bottomSteps * terrain.heightStepMeters,
          z - pierWidth / 2,
        ],
        [x + pierWidth / 2, top, z + pierWidth / 2],
      );
    if (pier.beam)
      addBox(
        [
          Math.min(x, deckX) - pierWidth / 2,
          top - beamHeight,
          Math.min(z, deckZ) - pierWidth / 2,
        ],
        [
          Math.max(x, deckX) + pierWidth / 2,
          top,
          Math.max(z, deckZ) + pierWidth / 2,
        ],
      );
  }
  for (const end of parts.abutments) {
    activeLevelMask = supportLevelMask(end.x, end.z, end.deckSteps, false);
    const [x, z] = center(end.x, end.z);
    const half = grid.metersPerTile / 2;
    const depth = roads.bridgeAbutmentDepthPixels * grid.metersPerPixel;
    const ex = x + end.dx * half;
    const ez = z + end.dz * half;
    const px = -end.dz * half;
    const pz = end.dx * half;
    const y = end.deckSteps * terrain.heightStepMeters;
    const bottom = Math.min(
      end.groundSteps * terrain.heightStepMeters,
      y - thickness,
    );
    const a: Point = [ex + px, bottom, ez + pz];
    const b: Point = [ex - px, bottom, ez - pz];
    const c: Point = [ex - px - end.dx * depth, y, ez - pz - end.dz * depth];
    const d: Point = [ex + px - end.dx * depth, y, ez + pz - end.dz * depth];
    const e: Point = [ex + px, y, ez + pz];
    const f: Point = [ex - px, y, ez - pz];
    addFace([a, b, c, d]);
    addFace([a, d, e]);
    addFace([b, f, c]);
    addFace([d, c, f, e]);
    addFace([a, e, f, b]);
  }
  const normals: number[] = [];
  VertexData.ComputeNormals(positions, indices, normals);
  if (positions.length / 3 > 2 ** (Uint16Array.BYTES_PER_ELEMENT * 8))
    throw new Error("Bridge geometry exceeds the chunk vertex limit.");
  return {
    surface,
    structure: groupRoadWallGeometry(
      {
        positions: Float32Array.from(positions),
        normals: Float32Array.from(normals),
        uvs: Float32Array.from(uvs),
        colors: Float32Array.from(colors),
        indices: Uint16Array.from(indices),
      },
      triangleMasks,
    ),
  };
}
