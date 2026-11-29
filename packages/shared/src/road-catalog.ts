import { GAME_CONSTANTS } from "../constants.js";
import type { RoadProfileId } from "./road-profiles.js";

export type RoadSide = "north" | "east" | "south" | "west";
export type RoadDirection = "in" | "out";
export type RoadLaneDirection = "forward" | "reverse";
export type RoadLaneType = "drive" | "aux" | "sidewalk" | "stop";
export type RoadShape =
  | "straight"
  | "dead_end"
  | "t"
  | "x"
  | "curve"
  | "slope"
  | "transition"
  | "aux_start"
  | "aux"
  | "aux_end"
  | "diverge"
  | "merge"
  | "ramp_junction";

export interface RoadPoint {
  x: number;
  z: number;
}

export interface RoadCurveSegment {
  type: "line" | "cubic" | "arc";
  start: RoadPoint;
  end: RoadPoint;
  control1?: RoadPoint;
  control2?: RoadPoint;
  center?: RoadPoint;
  radius?: number;
  startAngleRadians?: number;
  sweepRadians?: number;
}

export interface RoadLaneSignature {
  type: RoadLaneType;
  direction: RoadDirection;
  lateralOffsetPx: number;
}

export interface RoadConnector {
  id: string;
  side: RoadSide;
  offsetPx: number;
  signature: {
    profile: RoadProfileId;
    lanes: RoadLaneSignature[];
  };
  heightSteps: number;
}

export interface RoadLane {
  id: string;
  type: RoadLaneType;
  direction: RoadLaneDirection;
  speedKmh: number;
  fromLaneType?: RoadLaneType;
  toLaneType?: RoadLaneType;
  from: string;
  to: string;
  segments: RoadCurveSegment[];
}

export interface RoadPiece {
  schemaVersion: number;
  id: string;
  profile: RoadProfileId;
  shape: RoadShape;
  footprint: {
    widthTiles: number;
    heightTiles: number;
    mask: Array<[number, number]>;
  };
  heights: { baseSteps: number };
  connectors: RoadConnector[];
  lanes: RoadLane[];
  mesh_hints: Record<string, unknown>;
}

const SIDES = ["north", "east", "south", "west"] as const;
const sideIndex: Record<RoadSide, number> = {
  north: 0,
  east: 1,
  south: 2,
  west: 3,
};

function compareLaneSignatures(
  left: RoadLaneSignature,
  right: RoadLaneSignature,
): number {
  const offsetDifference = left.lateralOffsetPx - right.lateralOffsetPx;
  if (offsetDifference !== 0) return offsetDifference;
  if (left.direction !== right.direction) {
    return left.direction < right.direction ? -1 : 1;
  }
  if (left.type !== right.type) return left.type < right.type ? -1 : 1;
  return 0;
}

function mapPoint(
  point: RoadPoint,
  widthPx: number,
  heightPx: number,
  rotation: number,
  mirror: boolean,
): RoadPoint {
  let { x, z } = point;
  if (mirror) x = widthPx - x;
  for (let turn = 0; turn < rotation; turn += 1) {
    [x, z] = [heightPx - z, x];
    [widthPx, heightPx] = [heightPx, widthPx];
  }
  return { x, z };
}

function transformSide(
  side: RoadSide,
  rotation: number,
  mirror: boolean,
): RoadSide {
  const mirroredSide: RoadSide =
    mirror && (side === "east" || side === "west")
      ? side === "east"
        ? "west"
        : "east"
      : side;
  return SIDES[(sideIndex[mirroredSide] + rotation) % SIDES.length];
}

function transformPiece(
  piece: RoadPiece,
  rotation: number,
  mirror: boolean,
): RoadPiece {
  const tilePx = GAME_CONSTANTS.grid.texturePixelsPerTile;
  const mask = piece.footprint.mask.map(([x, z]) => {
    let widthTiles = piece.footprint.widthTiles;
    let heightTiles = piece.footprint.heightTiles;
    if (mirror) x = widthTiles - 1 - x;
    for (let turn = 0; turn < rotation; turn += 1) {
      [x, z] = [heightTiles - 1 - z, x];
      [widthTiles, heightTiles] = [heightTiles, widthTiles];
    }
    return [x, z] as [number, number];
  });

  let widthTiles = piece.footprint.widthTiles;
  let heightTiles = piece.footprint.heightTiles;
  for (let turn = 0; turn < rotation; turn += 1) {
    [widthTiles, heightTiles] = [heightTiles, widthTiles];
  }

  const connectors = piece.connectors.map((connector) => {
    const side = transformSide(connector.side, rotation, mirror);
    const center = mapPoint(
      connectorCenterPoint(connector, piece.footprint),
      piece.footprint.widthTiles * tilePx,
      piece.footprint.heightTiles * tilePx,
      rotation,
      mirror,
    );
    return {
      ...connector,
      side,
      offsetPx: side === "north" || side === "south" ? center.x : center.z,
      signature: {
        profile: connector.signature.profile,
        lanes: connector.signature.lanes
          .map((lane) => {
            const lanePoint = mapPoint(
              connectorLanePoint(connector, piece.footprint, lane),
              piece.footprint.widthTiles * tilePx,
              piece.footprint.heightTiles * tilePx,
              rotation,
              mirror,
            );
            return {
              ...lane,
              lateralOffsetPx:
                side === "north" || side === "south"
                  ? lanePoint.x - center.x
                  : lanePoint.z - center.z,
            };
          })
          .sort(compareLaneSignatures),
      },
    };
  });

  const lanes = piece.lanes.map((lane) => ({
    ...lane,
    segments: lane.segments.map((segment) => ({
      ...segment,
      start: mapPoint(
        segment.start,
        piece.footprint.widthTiles * tilePx,
        piece.footprint.heightTiles * tilePx,
        rotation,
        mirror,
      ),
      end: mapPoint(
        segment.end,
        piece.footprint.widthTiles * tilePx,
        piece.footprint.heightTiles * tilePx,
        rotation,
        mirror,
      ),
      ...(segment.control1
        ? {
            control1: mapPoint(
              segment.control1,
              piece.footprint.widthTiles * tilePx,
              piece.footprint.heightTiles * tilePx,
              rotation,
              mirror,
            ),
          }
        : {}),
      ...(segment.control2
        ? {
            control2: mapPoint(
              segment.control2,
              piece.footprint.widthTiles * tilePx,
              piece.footprint.heightTiles * tilePx,
              rotation,
              mirror,
            ),
          }
        : {}),
      ...(segment.center
        ? {
            center: mapPoint(
              segment.center,
              piece.footprint.widthTiles * tilePx,
              piece.footprint.heightTiles * tilePx,
              rotation,
              mirror,
            ),
          }
        : {}),
      ...(segment.startAngleRadians !== undefined && segment.center
        ? {
            startAngleRadians: (() => {
              const center = mapPoint(
                segment.center,
                piece.footprint.widthTiles * tilePx,
                piece.footprint.heightTiles * tilePx,
                rotation,
                mirror,
              );
              const start = mapPoint(
                segment.start,
                piece.footprint.widthTiles * tilePx,
                piece.footprint.heightTiles * tilePx,
                rotation,
                mirror,
              );
              return Math.atan2(start.z - center.z, start.x - center.x);
            })(),
            sweepRadians: mirror
              ? -(segment.sweepRadians ?? 0)
              : (segment.sweepRadians ?? 0),
          }
        : {}),
    })),
  }));

  return {
    ...piece,
    footprint: {
      ...piece.footprint,
      widthTiles,
      heightTiles,
      mask,
    },
    connectors,
    lanes,
  };
}

export function connectorPoint(
  connector: RoadConnector,
  footprint: RoadPiece["footprint"],
): RoadPoint {
  const firstLane = connector.signature.lanes[0];
  return connectorLanePoint(connector, footprint, firstLane);
}

export function connectorLanePoint(
  connector: RoadConnector,
  footprint: RoadPiece["footprint"],
  lane: RoadLaneSignature | undefined,
): RoadPoint {
  const tilePx = GAME_CONSTANTS.grid.texturePixelsPerTile;
  const widthPx = footprint.widthTiles * tilePx;
  const heightPx = footprint.heightTiles * tilePx;
  const lateralOffsetPx = lane?.lateralOffsetPx ?? 0;
  switch (connector.side) {
    case "north":
      return { x: connector.offsetPx + lateralOffsetPx, z: 0 };
    case "east":
      return { x: widthPx, z: connector.offsetPx + lateralOffsetPx };
    case "south":
      return { x: connector.offsetPx + lateralOffsetPx, z: heightPx };
    case "west":
      return { x: 0, z: connector.offsetPx + lateralOffsetPx };
  }
}

function connectorCenterPoint(
  connector: RoadConnector,
  footprint: RoadPiece["footprint"],
): RoadPoint {
  const tilePx = GAME_CONSTANTS.grid.texturePixelsPerTile;
  const widthPx = footprint.widthTiles * tilePx;
  const heightPx = footprint.heightTiles * tilePx;
  switch (connector.side) {
    case "north":
      return { x: connector.offsetPx, z: 0 };
    case "east":
      return { x: widthPx, z: connector.offsetPx };
    case "south":
      return { x: connector.offsetPx, z: heightPx };
    case "west":
      return { x: 0, z: connector.offsetPx };
  }
}

export function rotateRoadPiece(
  piece: RoadPiece,
  quarterTurns: number,
): RoadPiece {
  if (!Number.isInteger(quarterTurns)) {
    throw new RangeError("Road rotation must be an integer number of turns.");
  }
  return transformPiece(piece, ((quarterTurns % 4) + 4) % 4, false);
}

export function mirrorRoadPiece(piece: RoadPiece): RoadPiece {
  return transformPiece(piece, 0, true);
}

const pieceModules = import.meta.glob<RoadPiece>(
  "../../../assets/roads/pieces/*.json",
  { eager: true, import: "default" },
);

export const ROAD_CATALOG: readonly RoadPiece[] = Object.values(
  pieceModules,
).sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
