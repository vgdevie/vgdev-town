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
