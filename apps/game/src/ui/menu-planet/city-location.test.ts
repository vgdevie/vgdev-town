import { describe, expect, it } from "vitest";
import { MENU_PLANET, PLANET_MIN_CITY_DISTANCE_DEG } from "@vgdev/shared";
import {
  choosePlanetLocation,
  planetDistanceDegrees,
  planetDirection,
} from "./city-location";
import { elevation } from "./terrain";

describe("planet city locations", () => {
  it("chooses the same seed-and-preset location on repeated runs", () => {
    expect(choosePlanetLocation("42", "coast")).toEqual(
      choosePlanetLocation("42", "coast"),
    );
    expect(choosePlanetLocation("42", "coast")).not.toEqual(
      choosePlanetLocation("42", "plain"),
    );
  });

  it.each(["coast", "river-valley", "plain"] as const)(
    "selects land suited to the %s preset",
    (preset) => {
      const location = choosePlanetLocation("42", preset);
      const height = elevation(planetDirection(location));
      const shore = MENU_PLANET.landThreshold;
      if (preset === "coast") {
        expect(height).toBeGreaterThan(shore);
        expect(height).toBeLessThan(shore + 0.075);
      } else if (preset === "river-valley") {
        expect(height).toBeGreaterThanOrEqual(shore + 0.07);
        expect(height).toBeLessThanOrEqual(shore + 0.19);
      } else {
        expect(height).toBeGreaterThanOrEqual(shore + 0.035);
        expect(height).toBeLessThanOrEqual(shore + 0.2);
      }
    },
  );

  it("keeps every new city beyond the minimum distance", () => {
    const cities = [choosePlanetLocation("1", "coast")];
    for (const seed of ["2", "3", "4", "5"]) {
      const location = choosePlanetLocation(seed, "plain", cities);
      for (const existing of cities) {
        expect(
          planetDistanceDegrees(location, existing),
        ).toBeGreaterThanOrEqual(PLANET_MIN_CITY_DISTANCE_DEG);
      }
      cities.push(location);
    }
  });

  it("rejects malformed or out-of-range seeds", () => {
    expect(() => choosePlanetLocation("-1", "coast")).toThrow(RangeError);
    expect(() => choosePlanetLocation("18446744073709551616", "coast")).toThrow(
      RangeError,
    );
  });
});
