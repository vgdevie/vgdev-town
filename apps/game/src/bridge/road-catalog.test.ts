import { describe, expect, it } from "vitest";
import {
  GAME_CONSTANTS,
  ROAD_CATALOG,
  connectorLanePoint,
  mirrorRoadPiece,
  rotateRoadPiece,
} from "@vgdev/shared";

function endpointGap(
  piece: (typeof ROAD_CATALOG)[number],
  connectorId: string,
  direction: "in" | "out",
  laneType: string,
  point: { x: number; z: number },
): number {
  const connector = piece.connectors.find(({ id }) => id === connectorId);
  if (!connector) return Number.POSITIVE_INFINITY;
  const candidates = connector.signature.lanes.filter(
    (lane) => lane.direction === direction && lane.type === laneType,
  );
  return Math.min(
    ...candidates.map((lane) => {
      const expected = connectorLanePoint(connector, piece.footprint, lane);
      return Math.hypot(expected.x - point.x, expected.z - point.z);
    }),
  );
}

describe("road catalog transforms", () => {
  it("rotates and mirrors occupied triangles with their tiles", () => {
    const source = ROAD_CATALOG.find(
      (piece) => piece.id === "core:avenue_4/turn_90",
    );
    if (!source) throw new Error("Missing test piece.");
    const piece = structuredClone(source);
    piece.footprint.triangles = [
      [0, 0, "n"],
      [1, 0, "w"],
    ];
    expect(rotateRoadPiece(piece, 1).footprint.triangles).toEqual([
      [1, 0, "e"],
      [1, 1, "n"],
    ]);
    expect(mirrorRoadPiece(piece).footprint.triangles).toEqual([
      [1, 0, "n"],
      [0, 0, "e"],
    ]);
    expect(rotateRoadPiece(rotateRoadPiece(piece, 1), 3)).toEqual(piece);
    expect(mirrorRoadPiece(mirrorRoadPiece(piece))).toEqual(piece);
  });

  it("aligns both ends of each width transition to tile-anchored straights", () => {
    const tilePx = GAME_CONSTANTS.grid.texturePixelsPerTile;
    for (const piece of ROAD_CATALOG.filter(
      (candidate) => candidate.shape === "transition",
    )) {
      for (const connector of piece.connectors) {
        const straight = ROAD_CATALOG.find(
          (candidate) =>
            candidate.profile === connector.signature.profile &&
            candidate.shape === "straight",
        );
        if (!straight) throw new Error("Missing straight road piece.");
        const opposite = straight.connectors.find(
          (candidate) =>
            (connector.side === "north" && candidate.side === "south") ||
            (connector.side === "south" && candidate.side === "north"),
        );
        if (!opposite) throw new Error("Missing opposite road connector.");
        expect((connector.offsetPx - opposite.offsetPx) % tilePx).toBe(0);
        for (const lane of connector.signature.lanes) {
          expect(
            opposite.signature.lanes.some(
              (candidate) =>
                candidate.type === lane.type &&
                candidate.lateralOffsetPx === lane.lateralOffsetPx &&
                candidate.direction !== lane.direction,
            ),
          ).toBe(true);
        }
      }
    }
  });

  it("connects each transformed turn to straight pieces of its profile", () => {
    const opposites = {
      north: "south",
      east: "west",
      south: "north",
      west: "east",
    } as const;
    for (const turn of ROAD_CATALOG.filter((piece) => piece.shape === "turn")) {
      const straight = ROAD_CATALOG.find(
        (piece) => piece.profile === turn.profile && piece.shape === "straight",
      );
      if (!straight) throw new Error(`Missing straight for ${turn.profile}`);
      for (const mirrored of [false, true]) {
        for (let rotation = 0; rotation < 4; rotation += 1) {
          const transformed = rotateRoadPiece(
            mirrored ? mirrorRoadPiece(turn) : turn,
            rotation,
          );
          for (const connector of transformed.connectors) {
            const matching = [0, 1, 2, 3].some((straightRotation) => {
              const candidate = rotateRoadPiece(
                mirrored ? mirrorRoadPiece(straight) : straight,
                straightRotation,
              );
              return candidate.connectors.some(
                (other) =>
                  other.side === opposites[connector.side] &&
                  other.offsetPx === connector.offsetPx &&
                  other.heightSteps === connector.heightSteps &&
                  other.signature.profile === connector.signature.profile &&
                  connector.signature.lanes.length ===
                    other.signature.lanes.length &&
                  connector.signature.lanes.every((lane) =>
                    other.signature.lanes.some(
                      (matchingLane) =>
                        lane.type === matchingLane.type &&
                        lane.lateralOffsetPx === matchingLane.lateralOffsetPx &&
                        lane.direction !== matchingLane.direction,
                    ),
                  ),
              );
            });
            expect(
              matching,
              `${turn.id} ${rotation} ${mirrored} ${connector.side}`,
            ).toBe(true);
          }
        }
      }
    }
  });

  it("loads generated pieces and round-trips every quarter turn and mirror", () => {
    expect(ROAD_CATALOG.length).toBeGreaterThan(0);
    for (const piece of ROAD_CATALOG) {
      for (let turns = 0; turns < 4; turns += 1) {
        expect(
          rotateRoadPiece(rotateRoadPiece(piece, turns), 4 - turns),
          `${piece.id} rotation round-trip ${turns}`,
        ).toEqual(piece);
        const rotated = rotateRoadPiece(piece, turns);
        for (const lane of rotated.lanes) {
          expect(
            endpointGap(
              rotated,
              lane.from,
              "in",
              lane.fromLaneType ?? lane.type,
              lane.segments[0].start,
            ),
            `${piece.id}/${lane.id} rotation ${turns} start`,
          ).toBeCloseTo(0, 7);
          const lastSegment = lane.segments.at(-1);
          if (!lastSegment) throw new Error("Road lane has no curve segments.");
          expect(
            endpointGap(
              rotated,
              lane.to,
              "out",
              lane.toLaneType ?? lane.type,
              lastSegment.end,
            ),
            `${piece.id}/${lane.id} rotation ${turns} end`,
          ).toBeCloseTo(0, 7);
        }
      }
      expect(mirrorRoadPiece(mirrorRoadPiece(piece))).toEqual(piece);
      const mirrored = mirrorRoadPiece(piece);
      for (const lane of mirrored.lanes) {
        expect(
          endpointGap(
            mirrored,
            lane.from,
            "in",
            lane.fromLaneType ?? lane.type,
            lane.segments[0].start,
          ),
          `${piece.id}/${lane.id} mirror start`,
        ).toBeCloseTo(0, 7);
        const lastSegment = lane.segments.at(-1);
        if (!lastSegment) throw new Error("Road lane has no curve segments.");
        expect(
          endpointGap(
            mirrored,
            lane.to,
            "out",
            lane.toLaneType ?? lane.type,
            lastSegment.end,
          ),
          `${piece.id}/${lane.id} mirror end`,
        ).toBeCloseTo(0, 7);
      }
    }
  });

  it("keeps every transformed connector lane on its footprint edge", () => {
    const tilePixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
    for (const piece of ROAD_CATALOG) {
      for (let turns = 0; turns < 4; turns += 1) {
        const rotated = rotateRoadPiece(piece, turns);
        const widthPx = rotated.footprint.widthTiles * tilePixels;
        const heightPx = rotated.footprint.heightTiles * tilePixels;
        for (const connector of rotated.connectors) {
          for (const signature of connector.signature.lanes) {
            const point = connectorLanePoint(
              connector,
              rotated.footprint,
              signature,
            );
            expect(point.x).toBeGreaterThanOrEqual(0);
            expect(point.x).toBeLessThanOrEqual(widthPx);
            expect(point.z).toBeGreaterThanOrEqual(0);
            expect(point.z).toBeLessThanOrEqual(heightPx);
          }
        }
      }
    }
  });
});
