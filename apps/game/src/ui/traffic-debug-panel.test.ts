// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrafficDebugData, TrafficFrameStats } from "@vgdev/shared";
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
  it("clears the selected car, layers and report mode on disable", () => {
    const onReportMode = vi.fn();
    const panel = createTrafficDebugPanel(document.body, {
      initialOpen: true,
      initialReportMode: true,
      onChange: vi.fn(),
      onReportMode,
    });
    panel.setSelectedVehicle("42");
    panel.root
      .querySelector<HTMLButtonElement>('[data-layer="lanes"]')!
      .click();
    panel.setEnabled(false);
    expect(panel.root.hidden).toBe(true);
    expect(panel.isOpen).toBe(false);
    expect(panel.getState().selectedVehicleId).toBeUndefined();
    expect(panel.getState().layers.lanes).toBe(false);
    expect(onReportMode).toHaveBeenLastCalledWith(false);
    panel.setEnabled(true);
    expect(panel.isOpen).toBe(false);
    panel.dispose();
  });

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

  it("keeps all routing frame metrics when debug counters update", () => {
    const panel = createTrafficDebugPanel(document.body, {
      onChange: vi.fn(),
      onReportMode: vi.fn(),
    });
    const stats: TrafficFrameStats = {
      elapsedSeconds: 1.12345,
      ticks: 1,
      lostSeconds: 0,
      requestQueueWaitMs: 0,
      tickMs: { average: 1, max: 2 },
      phases: {
        tripGenerationMs: 0,
        routeQueueMs: 0,
        orderingMs: 0,
        laneChangesMs: 0,
        movementMs: 0,
        intersectionsMs: 0,
        frameBuildMs: 0,
      },
      phaseMaxMs: {
        tripGenerationMs: 0,
        routeQueueMs: 0,
        orderingMs: 0,
        laneChangesMs: 0,
        movementMs: 0,
        intersectionsMs: 0,
        frameBuildMs: 0,
      },
      routing: {
        searches: 11,
        searchMs: 12,
        searchMsMax: 13,
        cacheHits: 14,
        cacheMisses: 15,
        trees: 16,
        treeBytes: 17408,
        treeBuilds: 18,
        treeMs: 19,
        queueLen: 20,
        queueWaitSMax: 21,
        tripsWaitingRoute: 22,
        nodesExpanded: 23,
      },
      stopReasons: {
        ...debugData.counters.stopReasons,
        noRoute: 24,
        zoneEdge: 25,
        queue: 26,
      },
      microAgents: 12,
      mesoAgents: 0,
      aggregateAgents: 0,
    };

    panel.updateFrame(30, 12, stats);
    panel.update(debugData);
    const routes = [...panel.root.querySelectorAll(".traffic-debug__stat")]
      .find((item) => item.querySelector("dt")?.textContent === "Routes")
      ?.querySelector("dd")?.textContent;
    expect(routes).toContain("11 searches");
    expect(routes).toContain("12.00 ms");
    expect(routes).toContain("13.00 ms max");
    expect(routes).toContain("14 hits");
    expect(routes).toContain("15 misses");
    expect(routes).toContain("23 nodes");
    expect(routes).toContain("queue 20");
    expect(routes).toContain("21.00 s max wait");
    expect(routes).toContain("22 waiting");
    const statsText = panel.root.querySelector(
      ".traffic-debug__stats",
    )?.textContent;
    expect(statsText).toContain("Frame delay1123.45 ms");
    expect(statsText).toContain("No route24");
    expect(statsText).toContain("Zone edge25");
    expect(statsText).toContain("Route queue26");
    panel.dispose();
  });
});
