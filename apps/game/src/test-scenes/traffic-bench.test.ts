import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  createTrafficBenchPlan,
  trafficBenchSceneParameters,
  validateTrafficBenchOptions,
} from "./traffic-bench";

describe("traffic bench planning", () => {
  it("is deterministic for seed, size, and vehicle target", () => {
    const first = createTrafficBenchPlan(256, 10000, 42);
    const second = createTrafficBenchPlan(256, 10000, 42);
    expect(second).toEqual(first);
  });

  it("changes the plan when the seed changes", () => {
    expect(
      createTrafficBenchPlan(256, 10000, "18446744073709551615").markers,
    ).not.toEqual(createTrafficBenchPlan(256, 10000, "4294967295").markers);
  });

  it("adds highway interchanges only for 128 tiles and larger", () => {
    expect(createTrafficBenchPlan(64, 2000, 42).report.interchanges).toBe(0);
    const plan = createTrafficBenchPlan(128, 5000, 42);
    expect(plan.report.interchanges).toBe(
      plan.commands.filter(({ t }) => t === "template.place").length,
    );
    expect(plan.commands).toContainEqual(
      expect.objectContaining({
        t: "road.build",
        profile: "highway",
        level: 1,
      }),
    );
    expect(plan.commands.some(({ t }) => t === "terrain.edit")).toBe(false);
  });

  it("keeps every marker inside the plateau and under the marker limit", () => {
    const plan = createTrafficBenchPlan(256, 10000, 42);
    const positions = new Set<string>();
    for (const marker of plan.markers) {
      expect(marker.x).toBeGreaterThanOrEqual(plan.bounds.min[0]);
      expect(marker.x).toBeLessThanOrEqual(plan.bounds.max[0]);
      expect(marker.z).toBeGreaterThanOrEqual(plan.bounds.min[1]);
      expect(marker.z).toBeLessThanOrEqual(plan.bounds.max[1]);
      const position = `${marker.x},${marker.z}`;
      expect(positions.has(position)).toBe(false);
      positions.add(position);
    }
  });

  it("plans enough unique sites for each 128/256 peak target", () => {
    for (const size of [128, 256]) {
      for (const target of [2000, 10000]) {
        const plan = createTrafficBenchPlan(size, target, 42);
        expect(plan.report.expectedVehicles).toBeGreaterThanOrEqual(
          target * 0.75,
        );
        expect(plan.report.expectedVehicles).toBeLessThanOrEqual(
          target * 1.25,
        );
      }
    }
  });

  it("uses the full marker budget for the 256/20000 routing stress case", () => {
    const plan = createTrafficBenchPlan(256, 20000, 42);
    expect(plan.markers).toHaveLength(GAME_CONSTANTS.worldFormat.maxTripMarkers);
    expect(new Set(plan.markers.map(({ x, z }) => `${x},${z}`)).size).toBe(
      plan.markers.length,
    );
  });

  it("reports marker capacity separately from the vehicle target", () => {
    const plan = createTrafficBenchPlan(128, 2000, 42);
    const units = { home: 40, work: 40, shop: 24, depot: 16 };
    expect(plan.report).toMatchObject({
      residents: plan.markers
        .filter(({ kind }) => kind === "home")
        .reduce((sum, { size }) => sum + units.home * size, 0),
      markerCapacity: plan.markers.reduce(
        (sum, { kind, size }) => sum + units[kind] * size,
        0,
      ),
      expectedVehicles: expect.any(Number),
      estimatedTripDurationSeconds:
        GAME_CONSTANTS.traffic.bench.estimatedTripDurationSeconds,
      targetVehicles: 2000,
    });
  });

  it("parses scene aliases and validates options", () => {
    expect(
      trafficBenchSceneParameters(
        new URLSearchParams(
          "test=traffic_bench&size=256&vehicles=10000&seed=42",
        ),
      ),
    ).toEqual({ size: 256, vehicles: 10000, seed: "42" });
    expect(
      trafficBenchSceneParameters(new URLSearchParams("test=traffic_10k")),
    ).toEqual({ size: 256, vehicles: 10000, seed: "42" });
    expect(
      trafficBenchSceneParameters(new URLSearchParams("test=traffic_20k")),
    ).toEqual({ size: 1024, vehicles: 20000, seed: "42" });
    expect(() => validateTrafficBenchOptions(65, 10000, 42)).toThrow();
    expect(() =>
      validateTrafficBenchOptions(128, 10000, "18446744073709551616"),
    ).toThrow();
  });
});
