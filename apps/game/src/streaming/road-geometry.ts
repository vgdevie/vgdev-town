/** Builds chunk-local road meshes, junction seams, markings, and barriers. */
// spec: 22#меши дорог и фаски
// spec: 22#gore и сужение
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import {
  GAME_CONSTANTS,
  ROAD_CATALOG,
  ROAD_MAX_LEVEL,
  ROAD_PROFILES,
  connectorLanePoint,
  mirrorRoadPiece,
  rotateRoadPiece,
} from "@vgdev/shared";
import type {
  RoadPiece,
  RoadPoint,
  RoadProfileId,
  RoadTriangle,
} from "@vgdev/shared";
import type { WallGeometry } from "./wall-geometry";

export interface RoadRenderPlacement {
  id: string;
  x: number;
  z: number;
  rotMirror: number;
  baseHeight: number;
  flags: number;
  crosswalks?: boolean;
}

export interface RoadGeometry {
  faceProfiles: readonly RoadProfileId[];
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  textureIndices: Uint8Array;
  indices: Uint16Array;
  levelGroups: readonly RoadLevelGroup[];
  medianBarrier: RoadWallGeometry;
}

export interface RoadLevelGroup {
  levelMask: number;
  verticesStart: number;
  verticesCount: number;
  indexStart: number;
  indexCount: number;
}

export interface RoadWallGeometry extends WallGeometry {
  levelGroups: readonly RoadLevelGroup[];
}

export function groupRoadWallGeometry(
  geometry: WallGeometry,
  triangleMasks: readonly number[],
): RoadWallGeometry {
  if (triangleMasks.length * 3 !== geometry.indices.length) {
    throw new Error("Road structure level masks do not match its triangles.");
  }
  if (geometry.positions.length / 3 > 2 ** (Uint16Array.BYTES_PER_ELEMENT * 8))
    throw new Error("Road structure exceeds the chunk vertex limit.");
  const grouped = new Map<number, number[]>();
  for (let triangle = 0; triangle < triangleMasks.length; triangle++) {
    const levelMask = triangleMasks[triangle];
    if (!Number.isInteger(levelMask) || levelMask <= 0) {
      throw new Error("Road structure has an invalid level mask.");
    }
    const indices = grouped.get(levelMask) ?? [];
    indices.push(
      geometry.indices[triangle * 3],
      geometry.indices[triangle * 3 + 1],
      geometry.indices[triangle * 3 + 2],
    );
    grouped.set(levelMask, indices);
  }
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const levelGroups: RoadLevelGroup[] = [];
  for (const [levelMask, group] of [...grouped.entries()].sort(
    ([first], [second]) => first - second,
  )) {
    const verticesStart = positions.length / 3;
    const indexStart = indices.length;
    const vertices = new Map<number, number>();
    for (const index of group) {
      let next = vertices.get(index);
      if (next === undefined) {
        next = positions.length / 3;
        vertices.set(index, next);
        positions.push(
          ...geometry.positions.subarray(index * 3, index * 3 + 3),
        );
        normals.push(...geometry.normals.subarray(index * 3, index * 3 + 3));
        uvs.push(...geometry.uvs.subarray(index * 2, index * 2 + 2));
        colors.push(...geometry.colors.subarray(index * 4, index * 4 + 4));
      }
      indices.push(next);
    }
    levelGroups.push({
      levelMask,
      verticesStart,
      verticesCount: vertices.size,
      indexStart,
      indexCount: group.length,
    });
  }
  if (positions.length / 3 > 2 ** (Uint16Array.BYTES_PER_ELEMENT * 8))
    throw new Error("Road structure exceeds the chunk vertex limit.");
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    uvs: Float32Array.from(uvs),
    colors: Float32Array.from(colors),
    indices: Uint16Array.from(indices),
    levelGroups,
  };
}

export interface RoadRenderSeam {
  first: RoadRenderPlacement;
  second: RoadRenderPlacement;
  normal: readonly [number, number];
  seamType: "lane_divider" | "aux_lane" | "median_barrier";
  auxStart: boolean;
  auxEnd: boolean;
  gore: boolean;
}

/**
 * Равномерная раскладка полос склеенного куска в его локальных пикселях.
 * Концы полос лежат на краях тайлов; полуширина конца измеряется вдоль края (`*Axis`).
 */
export interface RoadRenderLaneLayout {
  road: RoadRenderPlacement;
  lanes: Array<{
    start: RoadPoint;
    end: RoadPoint;
    startAxis: RoadPoint;
    endAxis: RoadPoint;
    startHalfWidth: number;
    endHalfWidth: number;
  }>;
  dividers: Array<{ start: RoadPoint; end: RoadPoint }>;
}

function parseLayoutPoint(value: unknown): RoadPoint {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    !value.every(
      (coordinate: unknown) =>
        typeof coordinate === "number" && Number.isFinite(coordinate),
    )
  )
    throw new Error("Road lane layout contains an invalid point.");
  return { x: value[0] as number, z: value[1] as number };
}

function parseLayoutNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new Error("Road lane layout contains an invalid width.");
  return value;
}

export function parseRoadRenderLaneLayouts(
  serialized: string,
): RoadRenderLaneLayout[] {
  const values: unknown = JSON.parse(serialized);
  if (!Array.isArray(values))
    throw new Error("Road lane layout data must be an array.");
  return values.map((value: unknown) => {
    if (
      typeof value !== "object" ||
      value === null ||
      !("road" in value) ||
      !("lanes" in value) ||
      !Array.isArray(value.lanes) ||
      !("dividers" in value) ||
      !Array.isArray(value.dividers)
    )
      throw new Error("Road lane layout data contains an invalid entry.");
    const [road] = parseRoadRenderPlacements(JSON.stringify([value.road]));
    return {
      road,
      lanes: value.lanes.map((lane: unknown) => {
        if (typeof lane !== "object" || lane === null)
          throw new Error("Road lane layout contains an invalid lane.");
        const entry = lane as Record<string, unknown>;
        return {
          start: parseLayoutPoint(entry.start),
          end: parseLayoutPoint(entry.end),
          startAxis: parseLayoutPoint(entry.startAxis),
          endAxis: parseLayoutPoint(entry.endAxis),
          startHalfWidth: parseLayoutNumber(entry.startHalfWidth),
          endHalfWidth: parseLayoutNumber(entry.endHalfWidth),
        };
      }),
      dividers: value.dividers.map((divider: unknown) => {
        if (typeof divider !== "object" || divider === null)
          throw new Error("Road lane layout contains an invalid divider.");
        const entry = divider as Record<string, unknown>;
        return {
          start: parseLayoutPoint(entry.start),
          end: parseLayoutPoint(entry.end),
        };
      }),
    };
  });
}

export function parseRoadRenderSeams(serialized: string): RoadRenderSeam[] {
  const values: unknown = JSON.parse(serialized);
  if (!Array.isArray(values))
    throw new Error("Road merge data must be an array.");
  return values.map((value: unknown) => {
    if (
      typeof value !== "object" ||
      value === null ||
      !("first" in value) ||
      !("second" in value) ||
      !("normal" in value) ||
      !Array.isArray(value.normal) ||
      value.normal.length !== 2 ||
      !value.normal.every(
        (coordinate: unknown) =>
          typeof coordinate === "number" && Number.isFinite(coordinate),
      ) ||
      !("seamType" in value) ||
      (value.seamType !== "lane_divider" &&
        value.seamType !== "aux_lane" &&
        value.seamType !== "median_barrier") ||
      !("auxStart" in value) ||
      typeof value.auxStart !== "boolean" ||
      !("auxEnd" in value) ||
      typeof value.auxEnd !== "boolean" ||
      !("gore" in value) ||
      typeof value.gore !== "boolean"
    )
      throw new Error("Road merge data contains an invalid seam.");
    const [first, second] = parseRoadRenderPlacements(
      JSON.stringify([value.first, value.second]),
    );
    const normalX: unknown = value.normal[0];
    const normalZ: unknown = value.normal[1];
    if (
      typeof normalX !== "number" ||
      typeof normalZ !== "number" ||
      Math.hypot(normalX, normalZ) === 0
    )
      throw new Error("Road merge normal is invalid.");
    return {
      first,
      second,
      normal: [normalX, normalZ],
      seamType: value.seamType,
      auxStart: value.auxStart,
      auxEnd: value.auxEnd,
      gore: value.gore,
    };
  });
}

const pieces = new Map(ROAD_CATALOG.map((piece) => [piece.id, piece]));
const tilePixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
const tileMeters = GAME_CONSTANTS.grid.metersPerTile;
const chunkSide = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const templates = new Map<string, RoadTemplate>();

/**
 * Раскладка слоёв атласа дорог в текстуре чанка (M5-14): слои лежат друг над
 * другом по v, каждый окружён полем из копий своих крайних строк, чтобы
 * билинейная фильтрация и мипмапы не подмешивали соседний слой. Однослойный
 * атлас — без полей.
 */
export function roadAtlasLayout(layers: number): {
  width: number;
  gutter: number;
  stride: number;
  rows: number;
} {
  const width = chunkSide * tilePixels;
  const gutter =
    layers > 1 ? GAME_CONSTANTS.roads.meshAtlasLayerGutterPixels : 0;
  const stride = width + 2 * gutter;
  return { width, gutter, stride, rows: layers * stride };
}

/** v текстуры чанка для v ∈ [0, 1] внутри слоя атласа layer из layers. */
export function roadAtlasV(v: number, layer: number, layers: number): number {
  if (layers === 1) return v;
  const { width, gutter, stride, rows } = roadAtlasLayout(layers);
  return (layer * stride + gutter + v * width) / rows;
}

function asphaltIndex(profile: RoadProfileId): number {
  const style = GAME_CONSTANTS.roads;
  if (profile === "dirt") return style.meshDirtPaletteIndex;
  if (profile === "highway" || profile === "ramp")
    return style.meshHighwayAsphaltPaletteIndex;
  if (profile === "regional" || profile.startsWith("transit"))
    return style.meshRegionalAsphaltPaletteIndex;
  return style.meshAsphaltPaletteIndex;
}

function dashVisible(profile: RoadProfileId, along: number): boolean {
  const style = GAME_CONSTANTS.roads;
  const long = ROAD_PROFILES[profile].backwardLanes === 0;
  const period = long
    ? style.meshLongMarkingPeriodPixels
    : style.meshMarkingDashPixels * 2;
  const dash = long
    ? style.meshLongMarkingDashPixels
    : style.meshMarkingDashPixels;
  return ((Math.floor(along) % period) + period) % period < dash;
}

interface RoadTemplate {
  piece: RoadPiece;
  texels: Uint8Array;
}

export function parseRoadRenderPlacements(
  serialized: string,
): RoadRenderPlacement[] {
  const values: unknown = JSON.parse(serialized);
  if (!Array.isArray(values))
    throw new Error("Road render data must be an array.");
  return values.map((value: unknown) => {
    const hasCrosswalks =
      typeof value === "object" && value !== null && "crosswalks" in value;
    const crosswalks = hasCrosswalks ? value.crosswalks : undefined;
    if (
      typeof value !== "object" ||
      value === null ||
      !("id" in value) ||
      typeof value.id !== "string" ||
      !("x" in value) ||
      typeof value.x !== "number" ||
      !Number.isSafeInteger(value.x) ||
      !("z" in value) ||
      typeof value.z !== "number" ||
      !Number.isSafeInteger(value.z) ||
      !("rotMirror" in value) ||
      typeof value.rotMirror !== "number" ||
      !Number.isInteger(value.rotMirror) ||
      !("baseHeight" in value) ||
      typeof value.baseHeight !== "number" ||
      !Number.isInteger(value.baseHeight) ||
      !("flags" in value) ||
      typeof value.flags !== "number" ||
      !Number.isInteger(value.flags) ||
      (hasCrosswalks && typeof crosswalks !== "boolean")
    ) {
      throw new Error("Road render data contains an invalid placement.");
    }
    return {
      id: value.id,
      x: value.x,
      z: value.z,
      rotMirror: value.rotMirror,
      baseHeight: value.baseHeight,
      flags: value.flags,
      ...(typeof crosswalks === "boolean" ? { crosswalks } : {}),
    };
  });
}

const triangleVertices: Record<RoadTriangle, readonly RoadPoint[]> = {
  n: [
    { x: 0, z: 0 },
    { x: tilePixels, z: 0 },
    { x: tilePixels / 2, z: tilePixels / 2 },
  ],
  e: [
    { x: tilePixels, z: 0 },
    { x: tilePixels, z: tilePixels },
    { x: tilePixels / 2, z: tilePixels / 2 },
  ],
  s: [
    { x: tilePixels, z: tilePixels },
    { x: 0, z: tilePixels },
    { x: tilePixels / 2, z: tilePixels / 2 },
  ],
  w: [
    { x: 0, z: tilePixels },
    { x: 0, z: 0 },
    { x: tilePixels / 2, z: tilePixels / 2 },
  ],
};

export function roadHeight(
  piece: RoadPiece,
  point: RoadPoint,
  baseHeight: number,
): number {
  const connectors = piece.connectors.map((connector) => ({
    point: connectorPoint(connector, piece),
    height: connector.heightSteps,
  }));
  const low = Math.min(...connectors.map(({ height }) => height));
  const high = Math.max(...connectors.map(({ height }) => height));
  if (low === high) {
    return (
      (baseHeight + low) * GAME_CONSTANTS.terrain.heightStepMeters +
      GAME_CONSTANTS.roads.meshSurfaceOffsetMeters
    );
  }
  const averageAt = (height: number): RoadPoint => {
    const points = connectors.filter(
      (connector) => connector.height === height,
    );
    return {
      x:
        points.reduce((sum, connector) => sum + connector.point.x, 0) /
        points.length,
      z:
        points.reduce((sum, connector) => sum + connector.point.z, 0) /
        points.length,
    };
  };
  const start = averageAt(low);
  const end = averageAt(high);
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const lengthSquared = dx * dx + dz * dz;
  const fraction =
    lengthSquared === 0
      ? 0
      : Math.max(
          0,
          Math.min(
            1,
            ((point.x - start.x) * dx + (point.z - start.z) * dz) /
              lengthSquared,
          ),
        );
  return (
    (baseHeight + low + (high - low) * fraction) *
      GAME_CONSTANTS.terrain.heightStepMeters +
    GAME_CONSTANTS.roads.meshSurfaceOffsetMeters
  );
}

function connectorPoint(
  connector: RoadPiece["connectors"][number],
  piece: RoadPiece,
): RoadPoint {
  return connectorLanePoint(connector, piece.footprint, undefined);
}

function segmentDistance(
  point: RoadPoint,
  start: RoadPoint,
  end: RoadPoint,
): number {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const lengthSquared = dx * dx + dz * dz;
  const t =
    lengthSquared === 0
      ? 0
      : Math.max(
          0,
          Math.min(
            1,
            ((point.x - start.x) * dx + (point.z - start.z) * dz) /
              lengthSquared,
          ),
        );
  return Math.hypot(point.x - start.x - t * dx, point.z - start.z - t * dz);
}

function rasterizeDiagonal(piece: RoadPiece): Uint8Array {
  const width = piece.footprint.widthTiles * tilePixels;
  const height = piece.footprint.heightTiles * tilePixels;
  const diagonalWidth = piece.mesh_hints.diagonalWidthPixels;
  const curbWidth = piece.mesh_hints.diagonalCurbPixels;
  if (
    piece.connectors.length !== 2 ||
    typeof diagonalWidth !== "number" ||
    typeof curbWidth !== "number"
  )
    throw new Error(`Invalid diagonal road geometry in ${piece.id}.`);
  const [start, end] = piece.connectors.map((connector) =>
    connectorPoint(connector, piece),
  );
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const length = Math.hypot(dx, dz);
  if (length === 0) throw new Error(`Invalid diagonal axis in ${piece.id}.`);
  const profile = ROAD_PROFILES[piece.profile];
  const style = GAME_CONSTANTS.roads;
  const texels = new Uint8Array(width * height);
  for (let z = 0; z < height; z++) {
    for (let x = 0; x < width; x++) {
      const distance = Math.abs(
        ((x + 0.5 - start.x) * dz - (z + 0.5 - start.z) * dx) / length,
      );
      let color: number = asphaltIndex(piece.profile);
      if (distance > (diagonalWidth - curbWidth * 2) / 2) {
        color =
          profile.sidewalkPixelsPerSide > 0 &&
          piece.mesh_hints.sidewalks !== false
            ? distance <=
              (diagonalWidth - curbWidth * 2) / 2 + style.meshCurbWidthPixels
              ? style.meshCurbPaletteIndex
              : style.meshSidewalkPaletteIndex
            : style.meshShoulderPaletteIndex;
      } else if (
        piece.mesh_hints.markings === "standard" &&
        profile.forwardLanes + profile.backwardLanes > 1 &&
        distance <= style.meshMarkingWidthPixels / 2 &&
        dashVisible(piece.profile, x)
      ) {
        color = style.meshMarkingPaletteIndex;
      }
      texels[z * width + x] = color;
    }
  }
  return texels;
}

function isHighwaySideJoin(piece: RoadPiece): boolean {
  const junction = piece.mesh_hints.junction;
  return (
    piece.shape === "side_join" &&
    typeof junction === "object" &&
    junction !== null &&
    "mainProfile" in junction &&
    junction.mainProfile === "highway"
  );
}

function rasterize(piece: RoadPiece): Uint8Array {
  if (piece.shape === "diag") return rasterizeDiagonal(piece);
  const width = piece.footprint.widthTiles * tilePixels;
  const height = piece.footprint.heightTiles * tilePixels;
  const texels = new Uint8Array(width * height);
  const style = GAME_CONSTANTS.roads;
  const segments = piece.lanes
    .filter((lane) => lane.type === "drive" || lane.type === "aux")
    .flatMap((lane) => {
      const connector = piece.connectors.find(
        (connector) => connector.id === lane.from,
      );
      if (!connector) throw new Error(`Missing connector in road ${piece.id}.`);
      const profile = ROAD_PROFILES[connector.signature.profile];
      return lane.segments.map((segment) => ({
        ...segment,
        profile: connector.signature.profile,
        halfWidth: profile.laneWidthPixels / 2,
      }));
    });
  if (piece.shape === "dead_end") {
    const connector = piece.connectors[0];
    if (!connector) throw new Error(`Road ${piece.id} has no connector.`);
    const profile = ROAD_PROFILES[connector.signature.profile];
    const start = connectorPoint(connector, piece);
    const inward = {
      north: { x: 0, z: 1 },
      east: { x: -1, z: 0 },
      south: { x: 0, z: -1 },
      west: { x: 1, z: 0 },
    }[connector.side];
    const halfWidth =
      (profile.laneWidthPixels *
        (profile.forwardLanes + profile.backwardLanes)) /
      2;
    const length = tilePixels - halfWidth;
    segments.splice(0, segments.length, {
      type: "line",
      start,
      end: { x: start.x + inward.x * length, z: start.z + inward.z * length },
      profile: connector.signature.profile,
      halfWidth,
    });
  }
  if (
    segments.length === 0 &&
    (piece.shape === "dead_end" ||
      piece.shape === "end_join" ||
      piece.shape === "diag_in")
  ) {
    for (const connector of piece.connectors) {
      for (const lane of connector.signature.lanes.filter(
        (lane) => lane.type === "drive",
      )) {
        const start = connectorLanePoint(connector, piece.footprint, lane);
        const inward = {
          north: { x: 0, z: 1 },
          east: { x: -1, z: 0 },
          south: { x: 0, z: -1 },
          west: { x: 1, z: 0 },
        }[connector.side];
        const length = tilePixels / 2;
        segments.push({
          type: "line",
          start,
          end: {
            x: start.x + inward.x * length,
            z: start.z + inward.z * length,
          },
          profile: connector.signature.profile,
          halfWidth:
            ROAD_PROFILES[connector.signature.profile].laneWidthPixels / 2,
        });
      }
    }
  }
  if (segments.length === 0)
    throw new Error(`Road ${piece.id} has no driving surface.`);
  const dividers: Array<{ start: RoadPoint; end: RoadPoint }> = [];
  const stopLines: Array<{ start: RoadPoint; end: RoadPoint }> = [];
  const isIntersection = ["t", "x", "diag_t", "diag_x", "side_join"].includes(
    piece.shape,
  );
  const junction = piece.mesh_hints.junction;
  // A side join keeps the highway's own lane markings; only the minor road ends.
  const keepsLaneMarkings = isHighwaySideJoin(piece);
  if (
    typeof junction === "object" &&
    junction !== null &&
    "stopLines" in junction
  ) {
    if (
      !Array.isArray(junction.stopLines) ||
      !junction.stopLines.every((id: unknown) => typeof id === "string")
    )
      throw new Error(`Invalid stop lines in ${piece.id}.`);
    for (const id of junction.stopLines) {
      const connector = piece.connectors.find(
        (connector) => connector.id === id,
      );
      if (!connector)
        throw new Error(`Missing stop-line connector in ${piece.id}.`);
      const center = connectorPoint(connector, piece);
      const profile = ROAD_PROFILES[connector.signature.profile];
      const halfWidth =
        (profile.laneWidthPixels *
          (profile.forwardLanes + profile.backwardLanes)) /
        2;
      const inset = style.meshMarkingDashPixels / 2;
      const inward = {
        north: { x: 0, z: 1 },
        east: { x: -1, z: 0 },
        south: { x: 0, z: -1 },
        west: { x: 1, z: 0 },
      }[connector.side];
      stopLines.push({
        start: {
          x: center.x + inward.x * inset - inward.z * halfWidth,
          z: center.z + inward.z * inset + inward.x * halfWidth,
        },
        end: {
          x: center.x + inward.x * inset + inward.z * halfWidth,
          z: center.z + inward.z * inset - inward.x * halfWidth,
        },
      });
    }
  }
  if (
    piece.mesh_hints.markings === "standard" &&
    (!isIntersection || keepsLaneMarkings)
  ) {
    for (let firstIndex = 0; firstIndex < segments.length; firstIndex++) {
      const first = segments[firstIndex];
      const dx = first.end.x - first.start.x;
      const dz = first.end.z - first.start.z;
      const length = Math.hypot(dx, dz);
      if (length === 0) continue;
      for (const second of segments.slice(firstIndex + 1)) {
        const secondDx = second.end.x - second.start.x;
        const secondDz = second.end.z - second.start.z;
        const secondLength = Math.hypot(secondDx, secondDz);
        if (
          secondLength === 0 ||
          first.profile === "dirt" ||
          second.profile !== first.profile
        )
          continue;
        const parallel =
          Math.abs(dx * secondDz - dz * secondDx) < Number.EPSILON;
        const separation =
          Math.abs(
            (second.start.x - first.start.x) * dz -
              (second.start.z - first.start.z) * dx,
          ) / length;
        if (
          !parallel ||
          Math.abs(separation - first.halfWidth - second.halfWidth) >
            Number.EPSILON
        )
          continue;
        const reversed = dx * secondDx + dz * secondDz < 0;
        const secondStart = reversed ? second.end : second.start;
        const secondEnd = reversed ? second.start : second.end;
        dividers.push({
          start: {
            x: (first.start.x + secondStart.x) / 2,
            z: (first.start.z + secondStart.z) / 2,
          },
          end: {
            x: (first.end.x + secondEnd.x) / 2,
            z: (first.end.z + secondEnd.z) / 2,
          },
        });
      }
    }
  }
  for (let z = 0; z < height; z++) {
    for (let x = 0; x < width; x++) {
      const point = { x: x + 0.5, z: z + 0.5 };
      let closest = segments[0];
      let clearance = Number.POSITIVE_INFINITY;
      for (const segment of segments) {
        const distance =
          segmentDistance(point, segment.start, segment.end) -
          segment.halfWidth;
        if (distance < clearance) {
          clearance = distance;
          closest = segment;
        }
      }
      const profile = ROAD_PROFILES[closest.profile];
      let paletteIndex: number = asphaltIndex(closest.profile);
      if (clearance > 0) {
        paletteIndex =
          profile.sidewalkPixelsPerSide > 0 &&
          piece.mesh_hints.sidewalks !== false
            ? clearance <= style.meshCurbWidthPixels
              ? style.meshCurbPaletteIndex
              : style.meshSidewalkPaletteIndex
            : style.meshShoulderPaletteIndex;
      }
      if (
        dividers.some((divider) => {
          const dx = divider.end.x - divider.start.x;
          const dz = divider.end.z - divider.start.z;
          const along = Math.abs(dx) >= Math.abs(dz) ? x : z;
          return (
            dashVisible(piece.profile, along) &&
            segmentDistance(point, divider.start, divider.end) <=
              style.meshMarkingWidthPixels / 2
          );
        })
      ) {
        paletteIndex = style.meshMarkingPaletteIndex;
      }
      if (
        stopLines.some(
          (line) =>
            segmentDistance(point, line.start, line.end) <=
            style.meshMarkingWidthPixels / 2,
        )
      )
        paletteIndex = style.meshMarkingPaletteIndex;
      texels[z * width + x] = paletteIndex;
    }
  }
  return texels;
}

const layoutTexels = new Map<string, Uint8Array>();

type LayoutLane = RoadRenderLaneLayout["lanes"][number];

/** Четырёхугольник полосы: концы срезаны по краям тайлов, а не скруглены. */
function laneQuad(lane: LayoutLane): RoadPoint[] {
  const dx = lane.end.x - lane.start.x;
  const dz = lane.end.z - lane.start.z;
  const corner = (
    point: RoadPoint,
    axis: RoadPoint,
    halfWidth: number,
    sign: number,
  ): RoadPoint => {
    const facing = axis.z * dx - axis.x * dz >= 0 ? 1 : -1;
    return {
      x: point.x + axis.x * halfWidth * sign * facing,
      z: point.z + axis.z * halfWidth * sign * facing,
    };
  };
  return [
    corner(lane.start, lane.startAxis, lane.startHalfWidth, -1),
    corner(lane.end, lane.endAxis, lane.endHalfWidth, -1),
    corner(lane.end, lane.endAxis, lane.endHalfWidth, 1),
    corner(lane.start, lane.startAxis, lane.startHalfWidth, 1),
  ];
}

function insideConvex(
  point: RoadPoint,
  polygon: readonly RoadPoint[],
): boolean {
  const epsilon = 1e-6;
  let positive = false;
  let negative = false;
  for (let index = 0; index < polygon.length; index++) {
    const start = polygon[index];
    const end = polygon[(index + 1) % polygon.length];
    const cross =
      (end.x - start.x) * (point.z - start.z) -
      (end.z - start.z) * (point.x - start.x);
    if (cross > epsilon) positive = true;
    if (cross < -epsilon) negative = true;
    if (positive && negative) return false;
  }
  return true;
}

/** Пиксель разметки: на прямых — 1–2 px как в шаблоне, на наклонных — ровно один пиксель в строке. */
function onDivider(
  point: RoadPoint,
  divider: RoadRenderLaneLayout["dividers"][number],
): boolean {
  const style = GAME_CONSTANTS.roads;
  const dx = divider.end.x - divider.start.x;
  const dz = divider.end.z - divider.start.z;
  const half = style.meshMarkingWidthPixels / 2;
  const epsilon = 1e-6;
  if (Math.abs(dx) < epsilon || Math.abs(dz) < epsilon)
    return segmentDistance(point, divider.start, divider.end) <= half;
  const byRow = Math.abs(dz) >= Math.abs(dx);
  const t = byRow
    ? (point.z - divider.start.z) / dz
    : (point.x - divider.start.x) / dx;
  if (t < 0 || t > 1) return false;
  const offset = byRow
    ? point.x - (divider.start.x + dx * t)
    : point.z - (divider.start.z + dz * t);
  return offset > -half && offset <= half;
}

function rasterizeLayout(
  piece: RoadPiece,
  layout: RoadRenderLaneLayout,
): Uint8Array {
  const key = `${piece.id}:${JSON.stringify(layout.lanes)}:${JSON.stringify(layout.dividers)}`;
  const cached = layoutTexels.get(key);
  if (cached) return cached;
  const width = piece.footprint.widthTiles * tilePixels;
  const height = piece.footprint.heightTiles * tilePixels;
  const style = GAME_CONSTANTS.roads;
  const profile = ROAD_PROFILES[piece.profile];
  const roadside =
    profile.sidewalkPixelsPerSide > 0 && piece.mesh_hints.sidewalks !== false
      ? style.meshSidewalkPaletteIndex
      : style.meshShoulderPaletteIndex;
  const quads = layout.lanes.map(laneQuad);
  const texels = new Uint8Array(width * height);
  for (let z = 0; z < height; z++) {
    for (let x = 0; x < width; x++) {
      const point = { x: x + 0.5, z: z + 0.5 };
      const paved = quads.some((quad) => insideConvex(point, quad));
      let paletteIndex: number = paved ? asphaltIndex(piece.profile) : roadside;
      if (
        !paved &&
        roadside === style.meshSidewalkPaletteIndex &&
        quads.some((quad) =>
          quad.some(
            (start, index) =>
              segmentDistance(point, start, quad[(index + 1) % quad.length]) <=
              style.meshCurbWidthPixels,
          ),
        )
      )
        paletteIndex = style.meshCurbPaletteIndex;
      if (
        paved &&
        layout.dividers.some((divider) => {
          const along =
            Math.abs(divider.end.x - divider.start.x) >=
            Math.abs(divider.end.z - divider.start.z)
              ? x
              : z;
          return dashVisible(piece.profile, along) && onDivider(point, divider);
        })
      )
        paletteIndex = style.meshMarkingPaletteIndex;
      texels[z * width + x] = paletteIndex;
    }
  }
  layoutTexels.set(key, texels);
  return texels;
}
function templateFor(placement: RoadRenderPlacement): RoadTemplate {
  const variant = placement.rotMirror & 7;
  const key = `${placement.id}:${variant}`;
  const cached = templates.get(key);
  if (cached) return cached;
  const original = pieces.get(placement.id);
  if (!original) throw new Error(`Unknown road piece: ${placement.id}.`);
  const piece = rotateRoadPiece(
    variant & (1 << 2) ? mirrorRoadPiece(original) : original,
    variant & 3,
  );
  const template = { piece, texels: rasterize(piece) };
  templates.set(key, template);
  return template;
}

interface CrosswalkLine {
  start: RoadPoint;
  end: RoadPoint;
}

function crosswalkApproachLines(
  placements: readonly RoadRenderPlacement[],
  layer: "ground" | "bridge",
): Map<string, CrosswalkLine[]> {
  const result = new Map<string, CrosswalkLine[]>();
  const sideData = {
    north: {
      dx: 0,
      dz: 1,
      outward: { x: 0, z: 1 },
      opposite: "south",
    },
    east: {
      dx: 1,
      dz: 0,
      outward: { x: 1, z: 0 },
      opposite: "west",
    },
    south: {
      dx: 0,
      dz: -1,
      outward: { x: 0, z: -1 },
      opposite: "north",
    },
    west: {
      dx: -1,
      dz: 0,
      outward: { x: -1, z: 0 },
      opposite: "east",
    },
  } as const;
  const isSameLayer = (placement: RoadRenderPlacement) =>
    Boolean(placement.flags & GAME_CONSTANTS.roads.bridgeFlag) ===
    (layer === "bridge");
  const toWorld = (
    placement: RoadRenderPlacement,
    point: RoadPoint,
  ): RoadPoint => ({
    x: placement.x * tilePixels + point.x,
    z: (placement.z + 1) * tilePixels - point.z,
  });
  const isIntersection = (shape: RoadPiece["shape"]) =>
    ["t", "x", "diag_t", "diag_x", "side_join"].includes(shape);
  const edgeKey = (
    road: RoadRenderPlacement,
    piece: RoadPiece,
    port: RoadPiece["connectors"][number],
  ) => {
    const point = toWorld(road, connectorPoint(port, piece));
    return [
      point.x,
      point.z,
      road.baseHeight + port.heightSteps,
      port.signature.profile,
    ].join(":");
  };
  const junctionEdges = new Set<string>();
  for (const road of placements) {
    if (!isSameLayer(road)) continue;
    const piece = templateFor(road).piece;
    if (isIntersection(piece.shape)) {
      for (const port of piece.connectors)
        junctionEdges.add(edgeKey(road, piece, port));
    }
  }
  const stripeWidth = GAME_CONSTANTS.roads.meshCrosswalkStripeWidthPixels;
  const stripeGap = GAME_CONSTANTS.roads.meshCrosswalkStripeGapPixels;
  const stripeInset = GAME_CONSTANTS.roads.meshCrosswalkInsetPixels;
  const stripeCount = GAME_CONSTANTS.roads.meshCrosswalkStripeCount;
  const stripeStep = stripeWidth + stripeGap;

  for (const placement of placements) {
    if (!isSameLayer(placement)) continue;
    const piece = templateFor(placement).piece;
    if (piece.shape !== "t" && piece.shape !== "x") continue;
    if (isHighwaySideJoin(piece)) continue;
    const hasUrbanRoad = piece.connectors.some(
      (connector) =>
        connector.signature.profile.startsWith("street") ||
        connector.signature.profile.startsWith("transit"),
    );
    if (!(placement.crosswalks ?? hasUrbanRoad)) continue;

    for (const connector of piece.connectors) {
      const side = sideData[connector.side];
      const approachX = placement.x + side.dx;
      const approachZ = placement.z + side.dz;
      const edge = toWorld(placement, connectorPoint(connector, piece));
      for (const approach of placements) {
        if (
          placementKey(approach) === placementKey(placement) ||
          !isSameLayer(approach)
        )
          continue;
        const approachPiece = templateFor(approach).piece;
        if (
          isIntersection(approachPiece.shape) ||
          approachPiece.shape === "turn_90" ||
          approachPiece.shape === "diag" ||
          approachPiece.shape === "diag_in" ||
          isHighwaySideJoin(approachPiece) ||
          !approachPiece.footprint.mask.some(
            ([tileX, tileZ]) =>
              approach.x + tileX === approachX &&
              approach.z - tileZ === approachZ,
          )
        )
          continue;
        const approachConnector = approachPiece.connectors.find(
          (candidate) =>
            candidate.side === side.opposite &&
            candidate.signature.profile === connector.signature.profile &&
            approach.baseHeight + candidate.heightSteps ===
              placement.baseHeight + connector.heightSteps,
        );
        if (!approachConnector) continue;
        const approachEdge = toWorld(
          approach,
          connectorPoint(approachConnector, approachPiece),
        );
        if (
          Math.abs(edge.x - approachEdge.x) > 0.001 ||
          Math.abs(edge.z - approachEdge.z) > 0.001
        )
          continue;

        // Skip both zebras on a single tile between junctions.
        const exit = approachPiece.connectors.find(
          (port) => port.side === connector.side,
        );
        if (exit && junctionEdges.has(edgeKey(approach, approachPiece, exit)))
          continue;

        const halfWidth =
          (ROAD_PROFILES[connector.signature.profile].laneWidthPixels *
            connector.signature.lanes.filter((lane) => lane.type === "drive")
              .length) /
          2;
        if (halfWidth === 0) continue;
        const outward = side.outward;
        const perpendicular = { x: -outward.z, z: outward.x };
        const lines = result.get(placementKey(approach)) ?? [];
        for (let stripe = 0; stripe < stripeCount; stripe++) {
          const offset = stripeInset + stripeWidth / 2 + stripe * stripeStep;
          const center = {
            x: edge.x + outward.x * offset,
            z: edge.z + outward.z * offset,
          };
          lines.push({
            start: {
              x: center.x - perpendicular.x * halfWidth,
              z: center.z - perpendicular.z * halfWidth,
            },
            end: {
              x: center.x + perpendicular.x * halfWidth,
              z: center.z + perpendicular.z * halfWidth,
            },
          });
        }
        result.set(placementKey(approach), lines);
      }
    }
  }
  return result;
}

export function roadPieceForPlacement(
  placement: RoadRenderPlacement,
): RoadPiece {
  return templateFor(placement).piece;
}

export function roadLevelMaskForPlacement(
  placement: RoadRenderPlacement,
  terrainSteps: number,
): number {
  const heights = roadPieceForPlacement(placement).connectors.map(
    (connector) => placement.baseHeight + connector.heightSteps - terrainSteps,
  );
  if (heights.length === 0)
    throw new Error(`Road ${placement.id} has no level connectors.`);
  const stepsPerLevel = GAME_CONSTANTS.terrain.bridgeLevelSteps;
  const low = Math.min(...heights) / stepsPerLevel;
  const high = Math.max(...heights) / stepsPerLevel;
  // Classify the whole ramp, not individual triangles that stop at half a level.
  const ramp = low !== high;
  const clamp = (level: number) => Math.max(0, Math.min(ROAD_MAX_LEVEL, level));
  const lowestLevel = clamp(ramp ? Math.floor(low) : Math.round(low));
  const highestLevel = clamp(ramp ? Math.ceil(high) : Math.round(high));
  let mask = 0;
  for (let level = lowestLevel; level <= highestLevel; level++)
    mask |= 1 << level;
  return mask;
}

function placementKey(road: RoadRenderPlacement): string {
  return `${road.id}:${road.x}:${road.z}:${road.rotMirror}:${road.baseHeight}:${road.flags}`;
}

/** Тупик съезда в склейке — тайл сужения; рисуется и измеряется как прямая. */
function auxiliaryTaperPlacement(
  road: RoadRenderPlacement,
): RoadRenderPlacement {
  const original = pieces.get(road.id);
  if (original?.shape !== "dead_end" || original.profile !== "ramp")
    return road;
  return { ...road, id: road.id.replace(/\/dead_end$/, "/straight") };
}

function roadCenter(road: RoadRenderPlacement): RoadPoint {
  const { piece } = templateFor(auxiliaryTaperPlacement(road));
  const segments = piece.lanes
    .filter((lane) => lane.type === "drive")
    .flatMap((lane) => lane.segments);
  if (segments.length === 0)
    throw new Error(`Missing drive lanes in ${road.id}.`);
  return {
    x:
      road.x * tilePixels +
      segments.reduce(
        (sum, segment) => sum + (segment.start.x + segment.end.x) / 2,
        0,
      ) /
        segments.length,
    z:
      (road.z + 1) * tilePixels -
      segments.reduce(
        (sum, segment) => sum + (segment.start.z + segment.end.z) / 2,
        0,
      ) /
        segments.length,
  };
}

function buildMedianBarrierGeometry(
  seams: readonly RoadRenderSeam[],
  cx: number,
  cz: number,
  layer: "ground" | "bridge",
  terrainHeight?: (x: number, z: number) => number | undefined,
): RoadWallGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const triangleMasks: number[] = [];
  const { grid, terrain, roads } = GAME_CONSTANTS;
  const tilePixels = grid.texturePixelsPerTile;
  const chunkMeters = grid.metersPerChunkEdge;
  const pixelMeters = grid.metersPerPixel;
  const color = terrain.wallRetainingTint;
  const capColor = terrain.wallCapTint;

  type FaceVertex = {
    point: readonly [number, number, number];
    uv: readonly [number, number];
  };
  const clip = (
    polygon: FaceVertex[],
    axis: 0 | 2,
    bound: number,
    keepGreater: boolean,
  ): FaceVertex[] => {
    const clipped: FaceVertex[] = [];
    for (let index = 0; index < polygon.length; index++) {
      const current = polygon[index];
      const next = polygon[(index + 1) % polygon.length];
      if (!current || !next) continue;
      const currentDistance = current.point[axis] - bound;
      const nextDistance = next.point[axis] - bound;
      const currentInside = keepGreater
        ? currentDistance >= 0
        : currentDistance <= 0;
      const nextInside = keepGreater ? nextDistance >= 0 : nextDistance <= 0;
      if (currentInside) clipped.push(current);
      if (currentInside === nextInside) continue;
      const fraction = currentDistance / (currentDistance - nextDistance);
      clipped.push({
        point: [
          current.point[0] + (next.point[0] - current.point[0]) * fraction,
          current.point[1] + (next.point[1] - current.point[1]) * fraction,
          current.point[2] + (next.point[2] - current.point[2]) * fraction,
        ],
        uv: [
          current.uv[0] + (next.uv[0] - current.uv[0]) * fraction,
          current.uv[1] + (next.uv[1] - current.uv[1]) * fraction,
        ],
      });
    }
    return clipped;
  };
  const addQuad = (
    points: readonly (readonly [number, number, number])[],
    normal: readonly [number, number, number],
    tint: readonly number[],
    uv: readonly (readonly [number, number])[],
    levelMask: number,
  ) => {
    let polygon = points.map((point, index) => {
      const texCoord = uv[index];
      if (!texCoord) throw new Error("Invalid median barrier face.");
      return { point, uv: texCoord };
    });
    polygon = clip(polygon, 0, 0, true);
    polygon = clip(polygon, 0, chunkMeters, false);
    polygon = clip(polygon, 2, 0, true);
    polygon = clip(polygon, 2, chunkMeters, false);
    if (polygon.length < 3) return;
    const base = positions.length / 3;
    for (const vertex of polygon) {
      positions.push(...vertex.point);
      normals.push(...normal);
      colors.push(tint[0] ?? 1, tint[1] ?? 1, tint[2] ?? 1, 1);
      uvs.push(...vertex.uv);
    }
    for (let vertex = 1; vertex < polygon.length - 1; vertex++) {
      indices.push(base, base + vertex, base + vertex + 1);
      triangleMasks.push(levelMask);
    }
  };

  const barrierSegments: {
    start: readonly [number, number];
    end: readonly [number, number];
    normal: readonly [number, number];
    startBottom: number;
    endBottom: number;
    levelMask: number;
  }[] = [];
  for (const seam of seams) {
    if (
      seam.seamType !== "median_barrier" ||
      Boolean(seam.first.flags & roads.bridgeFlag) !== (layer === "bridge")
    )
      continue;

    const first = seam.first;
    const second = seam.second;
    const terrainSteps = terrainHeight?.(first.x, first.z);
    if (terrainHeight && terrainSteps === undefined) {
      throw new Error(
        `Road level is missing terrain height at ${first.x},${first.z}.`,
      );
    }
    const levelMask = roadLevelMaskForPlacement(
      first,
      terrainSteps ?? first.baseHeight,
    );
    const piece = templateFor(first).piece;
    const toWorld = (placement: RoadRenderPlacement, point: RoadPoint) => ({
      x: placement.x * tilePixels + point.x,
      z: (placement.z + 1) * tilePixels - point.z,
    });
    const secondPiece = templateFor(second).piece;
    const diagonal = (shape: string) => shape === "diag" || shape === "diag_in";
    let worldSegments: { start: RoadPoint; end: RoadPoint }[];
    if (
      first.x === second.x &&
      first.z === second.z &&
      diagonal(piece.shape) &&
      diagonal(secondPiece.shape)
    ) {
      const tangentX = -seam.normal[1];
      const tangentZ = seam.normal[0];
      if (Math.abs(tangentX) !== 1 || Math.abs(tangentZ) !== 1)
        throw new Error("Diagonal median barrier has an invalid normal.");
      const centerX = (first.x + 0.5) * tilePixels;
      const centerZ = (first.z + 0.5) * tilePixels;
      worldSegments = [
        {
          start: {
            x: centerX - (tangentX * tilePixels) / 2,
            z: centerZ - (tangentZ * tilePixels) / 2,
          },
          end: {
            x: centerX + (tangentX * tilePixels) / 2,
            z: centerZ + (tangentZ * tilePixels) / 2,
          },
        },
      ];
    } else {
      const lane = piece.lanes.find(
        (lane) => lane.type === "drive" && lane.segments.length > 0,
      );
      if (!lane) throw new Error(`Missing highway lane in ${first.id}.`);
      const laneSegments = lane.segments.map((segment) => ({
        start: toWorld(first, segment.start),
        end: toWorld(first, segment.end),
      }));
      const segmentCenter = laneSegments.reduce(
        (center, segment) => ({
          x: center.x + (segment.start.x + segment.end.x) / 2,
          z: center.z + (segment.start.z + segment.end.z) / 2,
        }),
        { x: 0, z: 0 },
      );
      segmentCenter.x /= laneSegments.length;
      segmentCenter.z /= laneSegments.length;
      const firstCenter = roadCenter(first);
      const secondCenter = roadCenter(second);
      const offsetX = (firstCenter.x + secondCenter.x) / 2 - segmentCenter.x;
      const offsetZ = (firstCenter.z + secondCenter.z) / 2 - segmentCenter.z;
      worldSegments = laneSegments.map(({ start, end }) => ({
        start: { x: start.x + offsetX, z: start.z + offsetZ },
        end: { x: end.x + offsetX, z: end.z + offsetZ },
      }));
    }
    const toLocalMeters = (point: RoadPoint): readonly [number, number] => [
      point.x * pixelMeters - cx * chunkMeters,
      point.z * pixelMeters - cz * chunkMeters,
    ];
    const heightAt = (point: RoadPoint) =>
      roadHeight(
        piece,
        {
          x: point.x - first.x * tilePixels,
          z: (first.z + 1) * tilePixels - point.z,
        },
        first.baseHeight,
      );
    for (const { start: segmentStart, end: segmentEnd } of worldSegments) {
      barrierSegments.push({
        start: toLocalMeters(segmentStart),
        end: toLocalMeters(segmentEnd),
        normal: seam.normal,
        startBottom: heightAt(segmentStart),
        endBottom: heightAt(segmentEnd),
        levelMask,
      });
    }
  }

  const endpointKey = (point: readonly [number, number], bottom: number) =>
    `${point[0]}:${point[1]}:${bottom}`;
  const endpoints = new Map<string, typeof barrierSegments>();
  for (const segment of barrierSegments) {
    for (const [point, bottom] of [
      [segment.start, segment.startBottom],
      [segment.end, segment.endBottom],
    ] as const) {
      const key = endpointKey(point, bottom);
      const neighbors = endpoints.get(key) ?? [];
      neighbors.push(segment);
      endpoints.set(key, neighbors);
    }
  }
  const halfWidth = (roads.medianBarrierWidthPixels * pixelMeters) / 2;
  for (const segment of barrierSegments) {
    const dx = segment.end[0] - segment.start[0];
    const dz = segment.end[1] - segment.start[1];
    const segmentLength = Math.hypot(dx, dz);
    const normalLength = Math.hypot(...segment.normal);
    if (segmentLength === 0 || normalLength === 0)
      throw new Error("Median barrier has invalid dimensions.");
    const tangentX = dx / segmentLength;
    const tangentZ = dz / segmentLength;
    const normalX = segment.normal[0] / normalLength;
    const normalZ = segment.normal[1] / normalLength;
    const neighborsAt = (point: readonly [number, number], bottom: number) =>
      (endpoints.get(endpointKey(point, bottom)) ?? []).filter(
        (other) => other !== segment,
      );
    const startNeighbors = neighborsAt(segment.start, segment.startBottom);
    const endNeighbors = neighborsAt(segment.end, segment.endBottom);
    const turns = (neighbors: typeof barrierSegments) =>
      neighbors.some(
        (other) =>
          other.normal[0] * segment.normal[1] !==
          other.normal[1] * segment.normal[0],
      );
    const startExtension = turns(startNeighbors) ? halfWidth : 0;
    const endExtension = turns(endNeighbors) ? halfWidth : 0;
    const start = [
      segment.start[0] - tangentX * startExtension,
      segment.start[1] - tangentZ * startExtension,
    ];
    const end = [
      segment.end[0] + tangentX * endExtension,
      segment.end[1] + tangentZ * endExtension,
    ];
    const length = segmentLength + startExtension + endExtension;
    const grade = (segment.endBottom - segment.startBottom) / segmentLength;
    const startBottom = segment.startBottom - grade * startExtension;
    const endBottom = segment.endBottom + grade * endExtension;
    const height = roads.medianBarrierHeightPixels * pixelMeters;
    const startTop = startBottom + height;
    const endTop = endBottom + height;
    const startNegative: readonly [number, number, number] = [
      start[0] - normalX * halfWidth,
      startBottom,
      start[1] - normalZ * halfWidth,
    ];
    const startPositive: readonly [number, number, number] = [
      start[0] + normalX * halfWidth,
      startBottom,
      start[1] + normalZ * halfWidth,
    ];
    const endNegative: readonly [number, number, number] = [
      end[0] - normalX * halfWidth,
      endBottom,
      end[1] - normalZ * halfWidth,
    ];
    const endPositive: readonly [number, number, number] = [
      end[0] + normalX * halfWidth,
      endBottom,
      end[1] + normalZ * halfWidth,
    ];
    const startNegativeTop: readonly [number, number, number] = [
      startNegative[0],
      startTop,
      startNegative[2],
    ];
    const startPositiveTop: readonly [number, number, number] = [
      startPositive[0],
      startTop,
      startPositive[2],
    ];
    const endNegativeTop: readonly [number, number, number] = [
      endNegative[0],
      endTop,
      endNegative[2],
    ];
    const endPositiveTop: readonly [number, number, number] = [
      endPositive[0],
      endTop,
      endPositive[2],
    ];
    const sideUvs = [
      [0, 0],
      [length, 0],
      [length, height],
      [0, height],
    ] as const;
    addQuad(
      [startNegative, endNegative, endNegativeTop, startNegativeTop],
      [-normalX, 0, -normalZ],
      color,
      sideUvs,
      segment.levelMask,
    );
    addQuad(
      [startPositive, startPositiveTop, endPositiveTop, endPositive],
      [normalX, 0, normalZ],
      color,
      [
        [0, 0],
        [0, height],
        [length, height],
        [length, 0],
      ],
      segment.levelMask,
    );
    if (startNeighbors.length === 0)
      addQuad(
        [startNegative, startNegativeTop, startPositiveTop, startPositive],
        [-tangentX, 0, -tangentZ],
        color,
        [
          [0, 0],
          [0, height],
          [halfWidth * 2, height],
          [halfWidth * 2, 0],
        ],
        segment.levelMask,
      );
    if (endNeighbors.length === 0)
      addQuad(
        [endNegative, endPositive, endPositiveTop, endNegativeTop],
        [tangentX, 0, tangentZ],
        color,
        sideUvs,
        segment.levelMask,
      );
    const normalScale = Math.hypot(grade, 1);
    addQuad(
      [startNegativeTop, endNegativeTop, endPositiveTop, startPositiveTop],
      [
        (-tangentX * grade) / normalScale,
        1 / normalScale,
        (-tangentZ * grade) / normalScale,
      ],
      capColor,
      [
        [0, 0],
        [0, length],
        [halfWidth * 2, length],
        [halfWidth * 2, 0],
      ],
      segment.levelMask,
    );
  }

  return groupRoadWallGeometry(
    {
      positions: Float32Array.from(positions),
      normals: Float32Array.from(normals),
      uvs: Float32Array.from(uvs),
      colors: Float32Array.from(colors),
      indices: Uint16Array.from(indices),
    },
    triangleMasks,
  );
}

export function buildRoadGeometry(
  placements: readonly RoadRenderPlacement[],
  cx: number,
  cz: number,
  seams: readonly RoadRenderSeam[] = [],
  layer: "ground" | "bridge" = "ground",
  layouts: readonly RoadRenderLaneLayout[] = [],
  terrainHeight?: (x: number, z: number) => number | undefined,
  junction?: RoadJunctionContext,
): RoadGeometry {
  const layoutByKey = new Map(
    layouts.map((layout) => [placementKey(layout.road), layout]),
  );
  const groupedGeometry = new Map<
    number,
    {
      positions: number[];
      uvs: number[];
      /** Слой атласа для каждой вершины; v пересчитывается по числу слоёв. */
      uvLayers: number[];
      indices: number[];
      faceProfiles: RoadProfileId[];
    }
  >();
  const atlasWidth = chunkSide * tilePixels;
  const chunkX = cx * chunkSide;
  const chunkZ = cz * chunkSide;
  const margin = GAME_CONSTANTS.roads.meshJunctionMarginTiles;
  const extTiles = chunkSide + 2 * margin;
  const extWidth = extTiles * tilePixels;
  // Atlas of the chunk plus a margin of neighbouring tiles: junction corners near the
  // chunk edge see the same pixels in both chunks and stay seamless.
  const extAtlas = new Uint8Array(extWidth * extWidth);
  // Куски разных уровней на одном тайле (мост над мостом, M5-14) пишут одни и
  // те же мировые тексели: каждый уровень получает свой слой атласа, иначе
  // последний кусок перетирает разметку другого.
  const atlasLayers = [
    {
      atlas: extAtlas,
      writer: new Int32Array(extWidth * extWidth).fill(-1),
      coverage: new Uint8Array(extTiles * extTiles),
    },
  ];
  const writers: { piece: RoadPiece; placement: RoadRenderPlacement }[] = [];
  const pixelHeight = (writer: number, worldX: number, worldZ: number) => {
    const { piece, placement } = writers[writer];
    return roadHeight(
      piece,
      {
        x: worldX - placement.x * tilePixels,
        z: (placement.z + 1) * tilePixels - worldZ,
      },
      placement.baseHeight,
    );
  };
  const tiles: JunctionTiles = {
    extTiles,
    originX: chunkX - margin,
    originZ: chunkZ - margin,
    coverage: new Uint8Array(extTiles * extTiles),
    otherRoad: new Uint8Array(extTiles * extTiles),
    level: new Map(),
    source: new Map(),
    gore: new Uint8Array(extWidth * extWidth),
  };
  const extTile = (x: number, z: number) => {
    const localX = x - tiles.originX;
    const localZ = z - tiles.originZ;
    return localX < 0 || localX >= extTiles || localZ < 0 || localZ >= extTiles
      ? -1
      : localZ * extTiles + localX;
  };
  const crosswalksByApproach = crosswalkApproachLines(placements, layer);

  for (const placement of placements) {
    if (
      Boolean(placement.flags & GAME_CONSTANTS.roads.bridgeFlag) !==
      (layer === "bridge")
    ) {
      for (const [tileX, tileZ] of templateFor(placement).piece.footprint
        .mask) {
        const tile = extTile(placement.x + tileX, placement.z - tileZ);
        if (tile >= 0) tiles.otherRoad[tile] = 1;
      }
      continue;
    }
    const ownKey = placementKey(placement);
    const approachCrosswalks = crosswalksByApproach.get(ownKey) ?? [];
    const taperTile = seams.some(
      (seam) =>
        seam.seamType === "aux_lane" && placementKey(seam.second) === ownKey,
    );
    const { piece, texels: templateTexels } = templateFor(
      taperTile ? auxiliaryTaperPlacement(placement) : placement,
    );
    // Every write below is clipped to the chunk and its margin; pieces outside add nothing.
    if (
      !piece.footprint.mask.some(
        ([tileX, tileZ]) =>
          extTile(placement.x + tileX, placement.z - tileZ) >= 0,
      )
    )
      continue;
    const layout = layoutByKey.get(ownKey);
    const texels = layout ? rasterizeLayout(piece, layout) : templateTexels;
    const ownSeams = seams
      .filter(
        (seam) =>
          (placementKey(seam.first) === ownKey ||
            placementKey(seam.second) === ownKey) &&
          seam.seamType !== "median_barrier" &&
          !(layout && seam.seamType === "lane_divider"),
      )
      .map((seam) => {
        const first = roadCenter(seam.first);
        const second = roadCenter(seam.second);
        const length = Math.hypot(...seam.normal);
        const profile = ROAD_PROFILES[piece.profile];
        const nx = seam.normal[0] / length;
        const nz = seam.normal[1] / length;
        let closed = 0;
        if (seam.seamType === "aux_lane" && (seam.auxStart || seam.auxEnd)) {
          const continues = (direction: number) =>
            seams.some((other) => {
              if (other.seamType !== "aux_lane" || other === seam) return false;
              const center = roadCenter(other.second);
              return (
                Math.abs(center.x - (second.x - nz * direction * tilePixels)) <
                  1 &&
                Math.abs(center.z - (second.z + nx * direction * tilePixels)) <
                  1
              );
            });
          const forward = continues(1);
          const backward = continues(-1);
          closed = forward === backward ? 0 : forward ? -1 : 1;
          if (!forward && !backward) closed = seam.auxEnd ? 1 : -1;
        }
        return {
          ...seam,
          x: (first.x + second.x) / 2,
          z: (first.z + second.z) / 2,
          nx,
          nz,
          closed,
          ownRamp: placementKey(seam.second) === ownKey,
          half: Math.hypot(second.x - first.x, second.z - first.z) / 2,
          width: Math.max(
            profile.sidewalkPixelsPerSide,
            (profile.shoulderPixelsTotal + profile.barrierPixelsTotal) / 2,
          ),
        };
      });
    const triangles =
      piece.footprint.triangles ??
      piece.footprint.mask.flatMap(([x, z]) =>
        (["n", "e", "s", "w"] as const).map((side) => [x, z, side] as const),
      );
    const connectorHeights = new Set(
      piece.connectors.map((connector) => connector.heightSteps),
    );
    const flatLevel =
      connectorHeights.size === 1
        ? placement.baseHeight + [...connectorHeights][0]
        : null;
    for (const [tileX, tileZ, side] of triangles) {
      const tile = extTile(placement.x + tileX, placement.z - tileZ);
      if (tile < 0) continue;
      tiles.coverage[tile] |= triangleBits[side];
      const known = tiles.level.get(tile);
      tiles.level.set(
        tile,
        known === undefined || known === flatLevel ? flatLevel : null,
      );
      if (!tiles.source.has(tile)) tiles.source.set(tile, placement);
    }

    const emitMesh = (atlasLayer: number) => {
      for (const [tileX, tileZ, side] of triangles) {
        const tile = extTile(placement.x + tileX, placement.z - tileZ);
        if (tile >= 0)
          atlasLayers[atlasLayer].coverage[tile] |= triangleBits[side];
        const globalX = placement.x + tileX;
        const globalZ = placement.z - tileZ;
        if (
          Math.floor(globalX / chunkSide) !== cx ||
          Math.floor(globalZ / chunkSide) !== cz
        ) {
          continue;
        }
        const tileVertices = triangleVertices[side].map((point) => ({
          x: tileX * tilePixels + point.x,
          z: tileZ * tilePixels + point.z,
        }));
        const terrainSteps = terrainHeight?.(globalX, globalZ);
        if (terrainHeight && terrainSteps === undefined) {
          throw new Error(
            `Road level is missing terrain height at ${globalX},${globalZ}.`,
          );
        }
        const maxTerrainSteps = terrainSteps ?? placement.baseHeight;
        const tilePositions: number[] = [];
        const tileUvs: number[] = [];
        for (const point of tileVertices) {
          const x = (placement.x - chunkX + point.x / tilePixels) * tileMeters;
          const z =
            (placement.z - chunkZ + 1 - point.z / tilePixels) * tileMeters;
          const height = roadHeight(piece, point, placement.baseHeight);
          tilePositions.push(x, height, z);
          tileUvs.push(
            x / GAME_CONSTANTS.grid.metersPerChunkEdge,
            z / GAME_CONSTANTS.grid.metersPerChunkEdge,
          );
        }
        const levelMask = roadLevelMaskForPlacement(placement, maxTerrainSteps);
        const group = groupedGeometry.get(levelMask) ?? {
          positions: [],
          uvs: [],
          uvLayers: [],
          indices: [],
          faceProfiles: [],
        };
        const firstIndex = group.positions.length / 3;
        group.positions.push(...tilePositions);
        group.uvs.push(...tileUvs);
        group.uvLayers.push(atlasLayer, atlasLayer, atlasLayer);
        group.indices.push(firstIndex, firstIndex + 2, firstIndex + 1);
        group.faceProfiles.push(piece.profile);
        groupedGeometry.set(levelMask, group);
      }
    };
    const writes: number[] = [];
    const goreWrites: number[] = [];
    const sourceWidth = piece.footprint.widthTiles * tilePixels;
    for (const [tileX, tileZ] of piece.footprint.mask) {
      const localX = placement.x + tileX - tiles.originX;
      const localZ = placement.z - tileZ - tiles.originZ;
      if (localX < 0 || localX >= extTiles || localZ < 0 || localZ >= extTiles)
        continue;
      for (let pz = 0; pz < tilePixels; pz++) {
        for (let px = 0; px < tilePixels; px++) {
          const point = {
            x: tileX * tilePixels + px + 0.5,
            z: tileZ * tilePixels + pz + 0.5,
          };
          if (
            !triangles.some(
              ([tx, tz, side]) =>
                tx === tileX &&
                tz === tileZ &&
                inTriangle(px + 0.5, pz + 0.5, side),
            )
          )
            continue;
          const target =
            (localZ * tilePixels + tilePixels - 1 - pz) * extWidth +
            localX * tilePixels +
            px;
          let paletteIndex =
            texels[Math.floor(point.z) * sourceWidth + Math.floor(point.x)];
          const worldX = placement.x * tilePixels + point.x;
          const worldZ = (placement.z + 1) * tilePixels - point.z;
          for (const seam of ownSeams) {
            const signedAcross =
              (worldX - seam.x) * seam.nx + (worldZ - seam.z) * seam.nz;
            const along =
              (worldX - seam.x) * -seam.nz + (worldZ - seam.z) * seam.nx;
            if (seam.closed !== 0) {
              const distanceToEnd = along * seam.closed + seam.half;
              const ahead = seam.gore ? distanceToEnd : distanceToEnd / 2;
              if (seam.ownRamp && signedAcross > 0) {
                if (
                  seam.gore &&
                  ahead > 0 &&
                  signedAcross <= Math.min(ahead, seam.width)
                ) {
                  const edge =
                    signedAcross <=
                      GAME_CONSTANTS.roads.meshMarkingWidthPixels ||
                    Math.abs(ahead - signedAcross) <=
                      GAME_CONSTANTS.roads.meshMarkingWidthPixels;
                  const hatchSpacing =
                    GAME_CONSTANTS.roads.meshMarkingDashPixels;
                  const hatch =
                    ((Math.floor(ahead + signedAcross) % hatchSpacing) +
                      hatchSpacing) %
                      hatchSpacing <
                    GAME_CONSTANTS.roads.meshMarkingWidthPixels;
                  paletteIndex =
                    edge || hatch
                      ? GAME_CONSTANTS.roads.meshMarkingPaletteIndex
                      : asphaltIndex(piece.profile);
                  goreWrites.push(target);
                  break;
                }
                if (
                  !seam.gore &&
                  signedAcross > seam.half - ahead &&
                  ahead > 0
                ) {
                  const taperEdge =
                    Math.abs(signedAcross - (seam.half - ahead)) <=
                    GAME_CONSTANTS.roads.meshMarkingWidthPixels;
                  paletteIndex = taperEdge
                    ? GAME_CONSTANTS.roads.meshMarkingPaletteIndex
                    : GAME_CONSTANTS.roads.meshSidewalkPaletteIndex;
                  break;
                }
              }
            }
            const across = Math.abs(signedAcross);
            if (across > seam.width) continue;
            if (seam.seamType === "aux_lane") {
              if (seam.auxStart || seam.auxEnd) {
                paletteIndex = asphaltIndex(piece.profile);
              } else {
                const period =
                  GAME_CONSTANTS.roads.meshAuxLaneDashPixels +
                  GAME_CONSTANTS.roads.meshAuxLaneGapPixels;
                const dashAlong = worldX * -seam.nz + worldZ * seam.nx;
                const dash =
                  ((Math.floor(dashAlong) % period) + period) % period <
                  GAME_CONSTANTS.roads.meshAuxLaneDashPixels;
                paletteIndex =
                  across <= GAME_CONSTANTS.roads.meshMarkingWidthPixels / 2 &&
                  dash
                    ? GAME_CONSTANTS.roads.meshMarkingPaletteIndex
                    : asphaltIndex(piece.profile);
              }
            } else {
              const dash = dashVisible(
                piece.profile,
                Math.abs(seam.nx) > Math.abs(seam.nz) ? -worldZ : worldX,
              );
              paletteIndex =
                across <= GAME_CONSTANTS.roads.meshMarkingWidthPixels / 2 &&
                dash
                  ? GAME_CONSTANTS.roads.meshMarkingPaletteIndex
                  : asphaltIndex(piece.profile);
            }
          }
          if (
            approachCrosswalks.some(
              (line) =>
                segmentDistance(
                  { x: worldX, z: worldZ },
                  line.start,
                  line.end,
                ) <=
                GAME_CONSTANTS.roads.meshCrosswalkStripeWidthPixels / 2,
            )
          ) {
            paletteIndex = GAME_CONSTANTS.roads.meshMarkingPaletteIndex;
          }
          if (paletteIndex === GAME_CONSTANTS.roads.meshShoulderPaletteIndex)
            paletteIndex = GAME_CONSTANTS.roads.meshSidewalkPaletteIndex;
          if (paletteIndex === GAME_CONSTANTS.roads.meshSidewalkPaletteIndex)
            paletteIndex = sidewalkIndex(
              Math.floor(worldX),
              Math.floor(worldZ),
            );
          writes.push(target, paletteIndex);
        }
      }
    }
    const writer = writers.push({ piece, placement }) - 1;
    const step = GAME_CONSTANTS.terrain.heightStepMeters;
    const conflicts = (candidate: (typeof atlasLayers)[number]) => {
      for (let index = 0; index < writes.length; index += 2) {
        const target = writes[index];
        const other = candidate.writer[target];
        if (other < 0) continue;
        const worldX = tiles.originX * tilePixels + (target % extWidth) + 0.5;
        const worldZ =
          tiles.originZ * tilePixels + Math.floor(target / extWidth) + 0.5;
        if (
          Math.abs(
            pixelHeight(other, worldX, worldZ) -
              pixelHeight(writer, worldX, worldZ),
          ) >= step
        )
          return true;
      }
      return false;
    };
    let atlasLayer = atlasLayers.findIndex(
      (candidate) => !conflicts(candidate),
    );
    if (atlasLayer < 0) {
      atlasLayer =
        atlasLayers.push({
          atlas: new Uint8Array(extWidth * extWidth),
          writer: new Int32Array(extWidth * extWidth).fill(-1),
          coverage: new Uint8Array(extTiles * extTiles),
        }) - 1;
    }
    const target = atlasLayers[atlasLayer];
    for (let index = 0; index < writes.length; index += 2) {
      target.atlas[writes[index]] = writes[index + 1];
      target.writer[writes[index]] = writer;
    }
    if (atlasLayer === 0) for (const pixel of goreWrites) tiles.gore[pixel] = 1;
    emitMesh(atlasLayer);
  }

  const overlays =
    layer === "ground"
      ? applyJunctionCorners(extAtlas, tiles, junction)
      : new Map<number, JunctionOverlay>();
  const innerStart = margin * tilePixels;
  const layerSize = atlasWidth * atlasWidth;
  const textureIndices = new Uint8Array(layerSize * atlasLayers.length);
  atlasLayers.forEach(({ atlas }, atlasLayer) => {
    for (let row = 0; row < atlasWidth; row++) {
      const start = (row + innerStart) * extWidth + innerStart;
      textureIndices.set(
        atlas.subarray(start, start + atlasWidth),
        atlasLayer * layerSize + row * atlasWidth,
      );
    }
  });
  const renderedTriangles: [number, number, number, RoadTriangle][] = [];
  atlasLayers.forEach(({ coverage }, atlasLayer) => {
    for (let localZ = 0; localZ < chunkSide; localZ++) {
      for (let localX = 0; localX < chunkSide; localX++) {
        const bits = coverage[(localZ + margin) * extTiles + localX + margin];
        for (const side of ["n", "e", "s", "w"] as const)
          if (bits & triangleBits[side])
            renderedTriangles.push([atlasLayer, localX, localZ, side]);
      }
    }
  });
  for (const [tile, overlay] of overlays) {
    const localX = (tile % extTiles) - margin;
    const localZ = Math.floor(tile / extTiles) - margin;
    if (localX < 0 || localX >= chunkSide || localZ < 0 || localZ >= chunkSide)
      continue;
    for (const side of ["n", "e", "s", "w"] as const) {
      if (tiles.coverage[tile] & triangleBits[side]) continue;
      let painted = false;
      for (let pz = 0; pz < tilePixels && !painted; pz++) {
        for (let px = 0; px < tilePixels && !painted; px++) {
          painted =
            inTriangle(px + 0.5, pz + 0.5, side) &&
            textureIndices[
              (localZ * tilePixels + tilePixels - 1 - pz) * atlasWidth +
                localX * tilePixels +
                px
            ] !== GAME_CONSTANTS.roads.meshEmptyPaletteIndex;
        }
      }
      if (!painted) continue;
      renderedTriangles.push([0, localX, localZ, side]);
      const levelMask = roadLevelMaskForPlacement(
        overlay.placement,
        overlay.level,
      );
      const group = groupedGeometry.get(levelMask) ?? {
        positions: [],
        uvs: [],
        uvLayers: [],
        indices: [],
        faceProfiles: [],
      };
      const firstIndex = group.positions.length / 3;
      for (const point of triangleVertices[side]) {
        const x = (localX + point.x / tilePixels) * tileMeters;
        const z = (localZ + 1 - point.z / tilePixels) * tileMeters;
        group.positions.push(
          x,
          overlay.level * GAME_CONSTANTS.terrain.heightStepMeters +
            GAME_CONSTANTS.roads.meshSurfaceOffsetMeters,
          z,
        );
        group.uvs.push(
          x / GAME_CONSTANTS.grid.metersPerChunkEdge,
          z / GAME_CONSTANTS.grid.metersPerChunkEdge,
        );
        group.uvLayers.push(0);
      }
      group.indices.push(firstIndex, firstIndex + 2, firstIndex + 1);
      group.faceProfiles.push(roadPieceForPlacement(overlay.placement).profile);
      groupedGeometry.set(levelMask, group);
    }
  }
  for (const [atlasLayer, localX, localZ, side] of renderedTriangles) {
    for (let pz = 0; pz < tilePixels; pz++) {
      for (let px = 0; px < tilePixels; px++) {
        const index =
          atlasLayer * layerSize +
          (localZ * tilePixels + tilePixels - 1 - pz) * atlasWidth +
          localX * tilePixels +
          px;
        if (
          textureIndices[index] ===
            GAME_CONSTANTS.roads.meshEmptyPaletteIndex &&
          inTriangle(px + 0.5, pz + 0.5, side)
        )
          textureIndices[index] =
            GAME_CONSTANTS.roads.meshTransparentTextureIndex;
      }
    }
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const levelGroups: RoadLevelGroup[] = [];
  const faceProfiles: RoadProfileId[] = [];
  for (const [levelMask, group] of [...groupedGeometry.entries()].sort(
    ([first], [second]) => first - second,
  )) {
    const verticesStart = positions.length / 3;
    const indexStart = indices.length;
    positions.push(...group.positions);
    // Слои атласа лежат друг над другом по v; при одном слое uv не меняются.
    group.uvs.forEach((value, index) =>
      uvs.push(
        index % 2 === 0
          ? value
          : roadAtlasV(
              value,
              group.uvLayers[(index - 1) / 2],
              atlasLayers.length,
            ),
      ),
    );
    indices.push(...group.indices.map((index) => index + verticesStart));
    faceProfiles.push(...group.faceProfiles);
    levelGroups.push({
      levelMask,
      verticesStart,
      verticesCount: group.positions.length / 3,
      indexStart,
      indexCount: group.indices.length,
    });
  }
  const normals: number[] = [];
  VertexData.ComputeNormals(positions, indices, normals);
  return {
    positions: Float32Array.from(positions),
    faceProfiles,
    normals: Float32Array.from(normals),
    uvs: Float32Array.from(uvs),
    textureIndices,
    indices: Uint16Array.from(indices),
    levelGroups,
    medianBarrier: buildMedianBarrierGeometry(
      seams,
      cx,
      cz,
      layer,
      terrainHeight,
    ),
  };
}

function inTriangle(x: number, z: number, side: RoadTriangle): boolean {
  switch (side) {
    case "n":
      return z <= x && z <= tilePixels - x;
    case "e":
      return x >= z && x >= tilePixels - z;
    case "s":
      return z >= x && z >= tilePixels - x;
    case "w":
      return x <= z && x <= tilePixels - z;
  }
}

/** Соседство тайла для декоративного наложения на стыках дорог (M4-46). */
export interface RoadJunctionContext {
  /** Высота тайла в шагах, если все его углы на одной высоте; иначе undefined. */
  flatTerrainSteps(x: number, z: number): number | undefined;
  /** На тайле здание или вода: наложение сюда не заходит. */
  blocked(x: number, z: number): boolean;
}

interface JunctionTiles {
  extTiles: number;
  originX: number;
  originZ: number;
  /** Биты треугольников n/e/s/w, покрытых дорогами текущего слоя. */
  coverage: Uint8Array;
  /** Тайл занят дорогой другого слоя (мост над землёй или земля под мостом). */
  otherRoad: Uint8Array;
  /** Уровень ровной дороги текущего слоя на тайле; null — уклон или разные уровни. */
  level: Map<number, number | null>;
  source: Map<number, RoadRenderPlacement>;
  /** Пиксели расширенного атласа, нарисованные как «gore». */
  gore: Uint8Array;
}

interface JunctionOverlay {
  level: number;
  placement: RoadRenderPlacement;
}

const triangleBits: Record<RoadTriangle, number> = { n: 1, e: 2, s: 4, w: 8 };
const junctionEmpty = 0;
const junctionAsphalt = 1;
const junctionConcrete = 2;
const junctionMarking = 3;

function junctionClass(index: number): number {
  const roads = GAME_CONSTANTS.roads;
  if (index === roads.meshEmptyPaletteIndex) return junctionEmpty;
  if (index === roads.meshMarkingPaletteIndex) return junctionMarking;
  if (
    index === roads.meshSidewalkPaletteIndex ||
    index === roads.meshSidewalkJointPaletteIndex ||
    index === roads.meshCurbPaletteIndex ||
    index === roads.meshShoulderPaletteIndex
  )
    return junctionConcrete;
  return junctionAsphalt;
}

export function sidewalkIndex(worldX: number, worldZ: number): number {
  const roads = GAME_CONSTANTS.roads;
  return worldX % roads.meshSidewalkJointSpacingPixels === 0 ||
    worldZ % roads.meshSidewalkJointSpacingPixels === 0
    ? roads.meshSidewalkJointPaletteIndex
    : roads.meshSidewalkPaletteIndex;
}

/**
 * Декоративное сглаживание стыков (спека 22): вогнутые прямые углы полотна заливаются
 * асфальтовым треугольником, внешние углы бетона срезаются фаской 45°. Работает только
 * по пикселям атласа; модель дорог, занятость и граф полос не меняются.
 * Возвращает тайлы без своего покрытия, на которые зашло наложение.
 */
function applyJunctionCorners(
  atlas: Uint8Array,
  tiles: JunctionTiles,
  context: RoadJunctionContext | undefined,
): Map<number, JunctionOverlay> {
  const roads = GAME_CONSTANTS.roads;
  const chamfer = roads.meshJunctionChamferPixels;
  const width = tiles.extTiles * tilePixels;
  let minTileX = tiles.extTiles;
  let minTileZ = tiles.extTiles;
  let maxTileX = -1;
  let maxTileZ = -1;
  for (let tile = 0; tile < tiles.coverage.length; tile++) {
    if (tiles.coverage[tile] === 0) continue;
    const tileX = tile % tiles.extTiles;
    const tileZ = Math.floor(tile / tiles.extTiles);
    minTileX = Math.min(minTileX, tileX);
    minTileZ = Math.min(minTileZ, tileZ);
    maxTileX = Math.max(maxTileX, tileX);
    maxTileZ = Math.max(maxTileZ, tileZ);
  }
  if (maxTileX < 0) return new Map();
  // Все обращения к пикселям — не дальше тайла от покрытых тайлов: классы и суммы только в этой рамке.
  const boxX = Math.max(0, minTileX - 1) * tilePixels;
  const boxZ = Math.max(0, minTileZ - 1) * tilePixels;
  const boxWidth =
    (Math.min(tiles.extTiles - 1, maxTileX + 1) + 1) * tilePixels - boxX;
  const boxHeight =
    (Math.min(tiles.extTiles - 1, maxTileZ + 1) + 1) * tilePixels - boxZ;
  const classes = new Uint8Array(atlas.length);
  for (let row = boxZ; row < boxZ + boxHeight; row++)
    for (let col = boxX; col < boxX + boxWidth; col++)
      classes[row * width + col] = junctionClass(atlas[row * width + col]);
  const stride = boxWidth + 1;
  const sums = [junctionEmpty, junctionAsphalt, junctionConcrete].map(
    (kind) => {
      const table = new Int32Array(stride * (boxHeight + 1));
      for (let row = 0; row < boxHeight; row++) {
        let line = 0;
        for (let col = 0; col < boxWidth; col++) {
          if (classes[(row + boxZ) * width + col + boxX] === kind) line++;
          table[(row + 1) * stride + col + 1] =
            table[row * stride + col + 1] + line;
        }
      }
      return table;
    },
  );
  const blockCount = (
    kind: number,
    gx: number,
    gz: number,
    sx: number,
    sz: number,
  ) => {
    const table = sums[kind];
    const x0 = (sx > 0 ? gx : gx - chamfer) - boxX;
    const z0 = (sz > 0 ? gz : gz - chamfer) - boxZ;
    const x1 = x0 + chamfer;
    const z1 = z0 + chamfer;
    return (
      table[z1 * stride + x1] -
      table[z0 * stride + x1] -
      table[z1 * stride + x0] +
      table[z0 * stride + x0]
    );
  };
  const offset = (grid: number, sign: number, distance: number) =>
    sign > 0 ? grid + distance : grid - 1 - distance;
  const pixelAt = (col: number, row: number) =>
    col < 0 || col >= width || row < 0 || row >= width ? -1 : row * width + col;
  const tileOf = (pixel: number) =>
    Math.floor(Math.floor(pixel / width) / tilePixels) * tiles.extTiles +
    Math.floor((pixel % width) / tilePixels);
  const covered = (pixel: number) => {
    const bits = tiles.coverage[tileOf(pixel)];
    if (bits === 0) return false;
    const px = ((pixel % width) % tilePixels) + 0.5;
    const pz = tilePixels - 1 - (Math.floor(pixel / width) % tilePixels) + 0.5;
    return (["n", "e", "s", "w"] as const).some(
      (side) => (bits & triangleBits[side]) !== 0 && inTriangle(px, pz, side),
    );
  };
  const globalTile = (tile: number) => ({
    x: tiles.originX + (tile % tiles.extTiles),
    z: tiles.originZ + Math.floor(tile / tiles.extTiles),
  });
  /** Можно ли рисовать пиксель стыка на уровне level; "overlay" — нужен свой квад. */
  const permission = (pixel: number, level: number) => {
    const tile = tileOf(pixel);
    const own = tiles.level.get(tile);
    if (own !== undefined && own !== level) return "denied";
    if (covered(pixel)) return "own";
    if (!context || tiles.otherRoad[tile]) return "denied";
    const { x, z } = globalTile(tile);
    return !context.blocked(x, z) && context.flatTerrainSteps(x, z) === level
      ? "overlay"
      : "denied";
  };
  const overlays = new Map<number, JunctionOverlay>();
  const orientations = [
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ] as const;
  const area = chamfer * chamfer;
  const reach = 2 * chamfer;
  // Угол касается пикселя дороги, поэтому точки сетки ищутся только в замыкании покрытых тайлов.
  const scanTiles: number[] = [];
  for (let tile = 0; tile < tiles.coverage.length; tile++) {
    const tileX = tile % tiles.extTiles;
    const tileZ = Math.floor(tile / tiles.extTiles);
    const near = (dx: number, dz: number) =>
      tileX - dx >= 0 &&
      tileZ - dz >= 0 &&
      tiles.coverage[(tileZ - dz) * tiles.extTiles + tileX - dx] !== 0;
    if (near(0, 0) || near(1, 0) || near(0, 1) || near(1, 1))
      scanTiles.push(tile);
  }

  for (const scanTile of scanTiles) {
    const startX = (scanTile % tiles.extTiles) * tilePixels;
    const startZ = Math.floor(scanTile / tiles.extTiles) * tilePixels;
    for (
      let gz = Math.max(startZ, chamfer);
      gz < Math.min(startZ + tilePixels, width - chamfer + 1);
      gz++
    ) {
      for (
        let gx = Math.max(startX, chamfer);
        gx < Math.min(startX + tilePixels, width - chamfer + 1);
        gx++
      ) {
        const first = classes[(gz - 1) * width + gx - 1];
        if (
          classes[(gz - 1) * width + gx] === first &&
          classes[gz * width + gx - 1] === first &&
          classes[gz * width + gx] === first
        )
          continue;
        for (const [sx, sz] of orientations) {
          const quadrant = (o1: number, o2: number) =>
            pixelAt(offset(gx, sx, o1), offset(gz, sz, o2));
          const sideX = (o1: number, o2: number) =>
            pixelAt(offset(gx, -sx, o1), offset(gz, sz, o2));
          const sideZ = (o1: number, o2: number) =>
            pixelAt(offset(gx, sx, o1), offset(gz, -sz, o2));
          const opposite = (o1: number, o2: number) =>
            pixelAt(offset(gx, -sx, o1), offset(gz, -sz, o2));
          const open = (kind: number, signX: number, signZ: number) =>
            blockCount(kind, gx, gz, signX, signZ);
          const paved = (signX: number, signZ: number) =>
            open(junctionEmpty, signX, signZ) +
              open(junctionConcrete, signX, signZ) ===
            0;
          const writes: { pixel: number; value: number }[] = [];
          const overlayTiles = new Set<number>();
          const admit = (pixel: number, level: number) => {
            const access = permission(pixel, level);
            if (access === "overlay") overlayTiles.add(tileOf(pixel));
            return access !== "denied";
          };

          if (
            open(junctionAsphalt, sx, sz) === 0 &&
            open(junctionEmpty, sx, sz) + open(junctionConcrete, sx, sz) > 0 &&
            paved(-sx, sz) &&
            paved(sx, -sz) &&
            paved(-sx, -sz)
          ) {
            const shoulder = [sideX(0, 0), sideZ(0, 0), opposite(0, 0)].find(
              (pixel) => classes[pixel] === junctionAsphalt,
            );
            if (shoulder === undefined) continue;
            const tile = tileOf(shoulder);
            const level = tiles.level.get(tile);
            const source = tiles.source.get(tile);
            if (level === undefined || level === null || !source) continue;
            for (let o1 = 0; o1 < chamfer; o1++) {
              for (let o2 = 0; o2 < chamfer - o1; o2++) {
                const pixel = quadrant(o1, o2);
                if (
                  classes[pixel] === junctionEmpty ||
                  classes[pixel] === junctionConcrete
                )
                  writes.push({ pixel, value: atlas[shoulder] });
              }
            }
            let gore = false;
            for (let o1 = 0; o1 < chamfer && !gore; o1++) {
              for (let o2 = 0; o2 < chamfer && !gore; o2++) {
                gore =
                  tiles.gore[sideX(o1, o2)] === 1 ||
                  tiles.gore[sideZ(o1, o2)] === 1 ||
                  tiles.gore[opposite(o1, o2)] === 1;
              }
            }
            if (gore) {
              for (let o1 = 0; o1 < chamfer; o1++)
                writes.push({
                  pixel: quadrant(o1, chamfer - 1 - o1),
                  value: roads.meshMarkingPaletteIndex,
                });
            }
            const alongX = quadrant(0, chamfer);
            const alongZ = quadrant(chamfer, 0);
            if (
              alongX >= 0 &&
              alongZ >= 0 &&
              atlas[alongX] === roads.meshCurbPaletteIndex &&
              atlas[alongZ] === roads.meshCurbPaletteIndex
            ) {
              for (let o1 = 0; o1 <= chamfer; o1++) {
                const pixel = quadrant(o1, chamfer - o1);
                if (pixel >= 0 && classes[pixel] !== junctionAsphalt)
                  writes.push({ pixel, value: roads.meshCurbPaletteIndex });
              }
            }
            if (!writes.every(({ pixel }) => admit(pixel, level))) continue;
            const thickness = (first: (distance: number) => number) => {
              let run = 0;
              while (run < reach) {
                const pixel = first(run);
                if (pixel < 0 || classes[pixel] !== junctionConcrete) break;
                run++;
              }
              return run;
            };
            const sidewalk = Math.min(
              thickness((distance) => quadrant(distance, reach)),
              thickness((distance) => quadrant(reach, distance)),
            );
            const outer = chamfer + Math.round(sidewalk * Math.SQRT2);
            for (let o1 = 0; o1 < outer; o1++) {
              for (let o2 = Math.max(0, chamfer - o1); o2 < outer - o1; o2++) {
                const pixel = quadrant(o1, o2);
                if (pixel < 0 || classes[pixel] !== junctionEmpty) continue;
                if (!admit(pixel, level)) continue;
                writes.push({
                  pixel,
                  value: sidewalkIndex(
                    tiles.originX * tilePixels + (pixel % width),
                    tiles.originZ * tilePixels + Math.floor(pixel / width),
                  ),
                });
              }
            }
            for (const { pixel, value } of writes) atlas[pixel] = value;
            for (const tile of overlayTiles)
              if (!overlays.has(tile))
                overlays.set(tile, { level, placement: source });
            continue;
          }

          const corner = quadrant(0, 0);
          // Обе кромки угла — сплошной бетон: открытый торец дороги (асфальт у края) не срезается.
          const concreteEdges = () => {
            for (let distance = 0; distance < reach; distance++) {
              for (const pixel of [
                quadrant(distance, 0),
                quadrant(0, distance),
              ])
                if (pixel < 0 || classes[pixel] !== junctionConcrete)
                  return false;
            }
            return true;
          };
          if (
            context &&
            classes[corner] === junctionConcrete &&
            open(junctionEmpty, -sx, sz) === area &&
            open(junctionEmpty, sx, -sz) === area &&
            open(junctionEmpty, -sx, -sz) === area &&
            concreteEdges()
          ) {
            const tile = tileOf(corner);
            const level = tiles.level.get(tile);
            if (level === undefined || level === null) continue;
            let depth = 0;
            while (depth < chamfer) {
              let blocked = false;
              for (let o1 = 0; o1 <= depth; o1++) {
                const kind = classes[quadrant(o1, depth - o1)];
                blocked ||=
                  kind === junctionAsphalt || kind === junctionMarking;
              }
              if (blocked) break;
              depth++;
            }
            for (let o1 = 0; o1 < depth; o1++) {
              for (let o2 = 0; o2 < depth - o1; o2++) {
                const pixel = quadrant(o1, o2);
                if (classes[pixel] === junctionConcrete)
                  writes.push({ pixel, value: roads.meshEmptyPaletteIndex });
              }
            }
            const terrainReady = writes.every(({ pixel }) => {
              const { x, z } = globalTile(tileOf(pixel));
              return (
                permission(pixel, level) === "own" &&
                context.flatTerrainSteps(x, z) === level
              );
            });
            if (!terrainReady) continue;
            for (const { pixel, value } of writes) atlas[pixel] = value;
          }
        }
      }
    }
  }
  return overlays;
}
