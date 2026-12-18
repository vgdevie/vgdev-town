import { describe, expect, it } from "vitest";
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
    expect(createTrafficBenchPlan(256, 10000, 42).hash).not.toBe(
      createTrafficBenchPlan(256, 10000, 43).hash,
    );
  });

  it("adds highway interchanges only for 128 tiles and larger", () => {
    expect(createTrafficBenchPlan(64, 2000, 42).report.interchanges).toBe(0);
    expect(createTrafficBenchPlan(128, 5000, 42).report.interchanges).toBe(4);
  });

  it("keeps every marker inside the plateau and under the marker limit", () => {
    const plan = createTrafficBenchPlan(256, 10000, 42);
    for (const marker of plan.markers) {
      expect(marker.x).toBeGreaterThanOrEqual(-128);
      expect(marker.x).toBeLessThan(128);
      expect(marker.z).toBeGreaterThanOrEqual(-128);
      expect(marker.z).toBeLessThan(128);
    }
  });

  it("parses scene aliases and validates options", () => {
    expect(
      trafficBenchSceneParameters(
        new URLSearchParams("test=traffic_bench&size=256&vehicles=10000&seed=42"),
      ),
    ).toEqual({ size: 256, vehicles: 10000, seed: 42 });
    expect(
      trafficBenchSceneParameters(new URLSearchParams("test=traffic_10k")),
    ).toEqual({ size: 256, vehicles: 10000, seed: 42 });
    expect(
      trafficBenchSceneParameters(new URLSearchParams("test=traffic_20k")),
    ).toEqual({ size: 1024, vehicles: 20000, seed: 42 });
    expect(() => validateTrafficBenchOptions(65, 10000, 42)).toThrow();
  });
});
