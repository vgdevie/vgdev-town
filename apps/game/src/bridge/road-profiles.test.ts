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
      ["local_2", 32, 1, 1, 50, 1],
      ["local_2_oneway", 32, 2, 0, 50, 1],
      ["avenue_4", 64, 2, 2, 60, 2],
      ["highway_4", 64, 2, 2, 110, 3],
      ["highway_6", 96, 3, 3, 110, 3],
      ["ramp_1", 32, 1, 0, 60, 2],
    ]);
  });

  it("fits each profile's lanes and margins into its tile footprint", () => {
    const { laneWidthPixels } = GAME_CONSTANTS.roads;
    for (const profile of Object.values(ROAD_PROFILES)) {
      expect(profile.widthPixels).toBe(
        profile.widthTiles * GAME_CONSTANTS.grid.texturePixelsPerTile,
      );
      expect(
        (profile.forwardLanes + profile.backwardLanes) * laneWidthPixels +
          profile.sidewalkPixelsPerSide * 2 +
          profile.shoulderPixelsTotal +
          profile.medianPixels,
      ).toBe(profile.widthPixels);
    }
  });

  it("distinguishes one-way profiles and ramp priority in highway context", () => {
    expect(ROAD_PROFILES.local_2_oneway.backwardLanes).toBe(0);
    expect(ROAD_PROFILES.ramp_1.backwardLanes).toBe(0);
    expect(ROAD_PROFILES.local_2.backwardLanes).toBeGreaterThan(0);
    expect(ROAD_PROFILES.ramp_1.highwayPriorityClass).toBe(
      ROAD_PROFILES.highway_4.priorityClass,
    );
    expect(ROAD_PROFILES.ramp_1.priorityClass).toBe(
      ROAD_PROFILES.avenue_4.priorityClass,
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
