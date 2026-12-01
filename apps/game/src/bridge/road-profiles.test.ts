import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS, ROAD_PROFILES } from "@vgdev/shared";

describe("road profile data", () => {
  it("uses the specified widths, lane counts, speeds, and priorities", () => {
    expect(
      Object.entries(ROAD_PROFILES).map(([id, profile]) => [
        id,
        profile.widthPixels,
        profile.forwardLanes,
        profile.backwardLanes,
        profile.speedKmh,
        profile.priorityClass,
      ]),
    ).toEqual([
      ["dirt", 32, 1, 1, 30, 1],
      ["street", 32, 1, 1, 50, 2],
      ["street_oneway", 32, 2, 0, 50, 2],
      ["regional", 32, 1, 1, 90, 3],
      ["transit", 32, 1, 1, 90, 4],
      ["transit_oneway", 32, 2, 0, 90, 4],
      ["highway", 32, 2, 0, 110, 5],
      ["ramp", 32, 1, 0, 60, 3],
    ]);
  });

  it("fits each profile's lanes and margins into its tile footprint", () => {
    for (const profile of Object.values(ROAD_PROFILES)) {
      expect(profile.widthPixels).toBe(
        profile.widthTiles * GAME_CONSTANTS.grid.texturePixelsPerTile,
      );
      expect(
        (profile.forwardLanes + profile.backwardLanes) *
          profile.laneWidthPixels +
          profile.sidewalkPixelsPerSide * 2 +
          profile.shoulderPixelsTotal +
          profile.barrierPixelsTotal,
      ).toBe(profile.widthPixels);
    }
  });

  it("distinguishes one-way profiles and ramp priority in highway context", () => {
    expect(ROAD_PROFILES.street_oneway.backwardLanes).toBe(0);
    expect(ROAD_PROFILES.transit_oneway.backwardLanes).toBe(0);
    expect(ROAD_PROFILES.highway.backwardLanes).toBe(0);
    expect(ROAD_PROFILES.ramp.backwardLanes).toBe(0);
    expect(ROAD_PROFILES.street.backwardLanes).toBeGreaterThan(0);
    expect(ROAD_PROFILES.ramp.mergeTargetHighway).toBe(true);
    expect(ROAD_PROFILES.ramp.priorityClass).toBeLessThan(
      ROAD_PROFILES.highway.priorityClass,
    );
  });

  it("reserves pedestrian and stop lanes only for profiles with sidewalks", () => {
    for (const profile of Object.values(ROAD_PROFILES)) {
      expect(profile.nonTrafficLaneTypes).toEqual(
        profile.sidewalkPixelsPerSide > 0 ? ["sidewalk", "stop"] : [],
      );
    }
  });
});
