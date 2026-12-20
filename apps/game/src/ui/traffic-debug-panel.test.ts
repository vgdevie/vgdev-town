// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrafficDebugData } from "@vgdev/shared";
import { createTrafficDebugPanel } from "./traffic-debug-panel";

beforeEach(() => {
  document.body.replaceChildren();
});

const debugData: TrafficDebugData = {
  laneLoads: [],
  counters: {
    activeVehicles: 12,
    stuckVehicles: 2,
    stuckReroutes: 0,
    stuckRemovals: 3,
    removedLaneAgents: 1,
    searches: 0,
    cacheHits: 0,
    cacheMisses: 0,
    invalidations: 0,
    routeTrees: 0,
    routeTreeBuilds: 0,
    routeTreeMs: 0,
    completedMerge: 0,
    mergeElapsedTicks: 0,
    mergeStops: 0,
    flowBalance: [0, 0, 0, 0],
    tripsPerMinute: 4,
    simulationTick: 30,
    stopReasons: {
      intersectionWait: 1,
      conflictZone: 1,
      mergeWait: 0,
      noRoute: 0,
      zoneEdge: 0,
      closedLane: 0,
      queue: 0,
    },
  },
  sources: [],
  targets: [],
  gates: [],
  selectedVehicle: {
    id: "42",
    vehicleType: "car",
    stuckTimeSeconds: 2.5,
    currentLaneId: "lane-1",
    currentGoal: "work",
    route: ["lane-1", "lane-2"],
  },
};

describe("traffic debug panel", () => {
  it("reports layer, selection, and counter updates", () => {
    const onChange = vi.fn();
    const panel = createTrafficDebugPanel(document.body, {
      onChange,
      onReportMode: vi.fn(),
    });

    panel.root
      .querySelector<HTMLButtonElement>(".traffic-debug__toggle")
      ?.click();
    panel.root
      .querySelector<HTMLButtonElement>('[data-layer="congestion"]')
      ?.click();
    panel.setSelectedVehicle("42");
    panel.update(debugData);

    expect(panel.isOpen).toBe(true);
    expect(panel.getState().layers.congestion).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith({
      open: true,
      layers: {
        lanes: false,
        congestion: true,
        markers: true,
        gates: false,
      },
      selectedVehicleId: "42",
    });
    expect(panel.root.textContent).toContain("car · #42");
    expect(panel.root.textContent).toContain("lane-1 → lane-2");
    expect(
      panel.root.querySelector(".traffic-debug__stats")?.textContent,
    ).toContain("4");
    panel.dispose();
  });

  it("starts open in report mode and reports the mode change", () => {
    const onReportMode = vi.fn();
    const panel = createTrafficDebugPanel(document.body, {
      initialOpen: true,
      initialReportMode: true,
      onChange: vi.fn(),
      onReportMode,
    });

    expect(panel.isOpen).toBe(true);
    expect(panel.root.dataset.reportMode).toBe("true");
    expect(onReportMode).toHaveBeenCalledWith(true);
    panel.dispose();
  });
});
