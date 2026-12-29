/** createTrafficDebugPanel: traffic layer toggles, statistics and selected vehicle details. */
import {
  GAME_CONSTANTS,
  type TrafficDebugData,
  type TrafficFrameStats,
} from "@vgdev/shared";
import { UI_STRINGS } from "./strings";

export interface TrafficDebugLayers {
  lanes: boolean;
  congestion: boolean;
  markers: boolean;
  gates: boolean;
}

export interface TrafficDebugState {
  open: boolean;
  layers: TrafficDebugLayers;
  selectedVehicleId: string | undefined;
}

export interface TrafficDebugPanel {
  readonly root: HTMLElement;
  readonly isOpen: boolean;
  getState(): TrafficDebugState;
  setSelectedVehicle(vehicleId: string | undefined): void;
  update(data: TrafficDebugData): void;
  updateFrame(tick: number, count: number, stats?: TrafficFrameStats): void;
  dispose(): void;
}

interface TrafficDebugPanelOptions {
  initialOpen?: boolean;
  initialReportMode?: boolean;
  /** Extra button placed in the same row, before the panel toggle. */
  barStart?: HTMLElement | undefined;
  /** Extra controls placed under the layer buttons. */
  extra?: HTMLElement | undefined;
  onChange(state: TrafficDebugState): void;
  onReportMode(enabled: boolean): void;
}

type LayerKey = keyof TrafficDebugLayers;

const layerKeys: readonly LayerKey[] = [
  "lanes",
  "congestion",
  "markers",
  "gates",
];

export function createTrafficDebugPanel(
  container: HTMLElement,
  options: TrafficDebugPanelOptions,
): TrafficDebugPanel {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const root = document.createElement("section");
  root.className = "traffic-debug";
  root.dataset.testid = "traffic-debug-panel";
  root.setAttribute("aria-label", strings.trafficDebugTitle);

  const toggle = document.createElement("button");
  toggle.className = "traffic-debug__toggle";
  toggle.type = "button";
  toggle.textContent = strings.trafficDebugTitle;
  toggle.setAttribute("aria-label", strings.trafficDebugToggle);
  toggle.setAttribute("aria-expanded", String(options.initialOpen ?? false));

  const panel = document.createElement("div");
  panel.className = "traffic-debug__panel";
  panel.hidden = !(options.initialOpen ?? false);

  const header = document.createElement("header");
  header.className = "traffic-debug__header";
  const title = document.createElement("h2");
  title.textContent = strings.trafficDebugTitle;
  const reportMode = document.createElement("button");
  reportMode.className = "traffic-debug__report";
  reportMode.type = "button";
  reportMode.textContent = strings.trafficDebugReportMode;
  reportMode.setAttribute("aria-pressed", "false");
  header.append(title, reportMode);

  const layers = document.createElement("div");
  layers.className = "traffic-debug__layers";
  layers.setAttribute("aria-label", strings.trafficDebugTitle);
  const layerLabels: Record<LayerKey, string> = {
    lanes: strings.trafficDebugLayerLanes,
    congestion: strings.trafficDebugLayerCongestion,
    markers: strings.trafficDebugLayerMarkers,
    gates: strings.trafficDebugLayerGates,
  };
  const state: TrafficDebugState = {
    open: options.initialOpen ?? false,
    layers: {
      lanes: false,
      congestion: false,
      markers: true,
      gates: false,
    },
    selectedVehicleId: undefined,
  };

  for (const key of layerKeys) {
    const button = document.createElement("button");
    button.className = "traffic-debug__layer";
    button.type = "button";
    button.textContent = layerLabels[key];
    button.dataset.layer = key;
    button.setAttribute("aria-pressed", String(state.layers[key]));
    button.addEventListener("click", () => {
      state.layers[key] = !state.layers[key];
      button.setAttribute("aria-pressed", String(state.layers[key]));
      options.onChange(getState());
    });
    layers.append(button);
  }

  const hint = document.createElement("p");
  hint.className = "traffic-debug__hint";
  hint.textContent = strings.trafficDebugPickHint;

  const selection = document.createElement("section");
  selection.className = "traffic-debug__selection";
  selection.setAttribute("aria-live", "polite");
  const selectionTitle = document.createElement("h3");
  const selectionDetails = document.createElement("p");
  selectionDetails.className = "traffic-debug__details";
  const route = document.createElement("p");
  route.className = "traffic-debug__route";
  const clearSelection = document.createElement("button");
  clearSelection.className = "traffic-debug__clear";
  clearSelection.type = "button";
  clearSelection.textContent = strings.trafficDebugClearSelection;
  clearSelection.hidden = true;
  clearSelection.addEventListener("click", () => {
    setSelectedVehicle(undefined);
  });
  selection.append(selectionTitle, selectionDetails, route, clearSelection);

  const stats = document.createElement("dl");
  stats.className = "traffic-debug__stats";
  const statValues = new Map<string, HTMLElement>();
  const statLabels = [
    ["activeVehicles", strings.trafficDebugActiveVehicles],
    ["tripsPerMinute", strings.trafficDebugTripsPerMinute],
    ["stuckVehicles", strings.trafficDebugStuckVehicles],
    ["removedVehicles", strings.trafficDebugRemovedVehicles],
    ["simulationTick", strings.trafficDebugSimulationTick],
    ["tickDuration", strings.trafficDebugTickDuration],
    ["frameDelay", strings.trafficDebugFrameDelay],
    ["lostTime", strings.trafficDebugLostTime],
    ["intersectionWait", strings.trafficDebugIntersectionWait],
    ["conflictZone", strings.trafficDebugConflictZone],
    ["mergeWait", strings.trafficDebugMergeWait],
    ["noRoute", strings.trafficDebugNoRouteStop],
    ["zoneEdge", strings.trafficDebugZoneEdge],
    ["closedLane", strings.trafficDebugClosedLane],
    ["queue", strings.trafficDebugQueue],
    ["routes", strings.trafficDebugRouting],
  ] as const;
  for (const [key, label] of statLabels) {
    const item = document.createElement("div");
    item.className = "traffic-debug__stat";
    item.dataset.stat = key;
    const name = document.createElement("dt");
    name.textContent = label;
    const value = document.createElement("dd");
    value.textContent =
      key === "tickDuration"
        ? `${Math.round(
            GAME_CONSTANTS.traffic.simulationStepSeconds * 1000,
          )} ms`
        : "—";
    statValues.set(key, value);
    item.append(name, value);
    stats.append(item);
  }

  panel.append(header, layers, hint, selection, stats);
  if (options.extra) layers.after(options.extra);
  const bar = document.createElement("div");
  bar.className = "traffic-debug__bar";
  if (options.barStart) bar.append(options.barStart);
  bar.append(toggle);
  root.append(panel, bar);
  container.append(root);

  let reportModeEnabled = false;
  let lastFrameUpdate = -Infinity;
  let hasRoutingFrame = false;
  const getState = (): TrafficDebugState => ({
    open: state.open,
    layers: { ...state.layers },
    selectedVehicleId: state.selectedVehicleId,
  });
  const renderSelection = (data?: TrafficDebugData["selectedVehicle"]) => {
    if (!state.selectedVehicleId) {
      selectionTitle.textContent = strings.trafficDebugNoVehicle;
      selectionDetails.textContent = "";
      route.textContent = "";
      clearSelection.hidden = true;
      return;
    }
    clearSelection.hidden = false;
    if (!data || data.id !== state.selectedVehicleId) {
      selectionTitle.textContent = `${strings.trafficDebugNoVehicle} · #${state.selectedVehicleId}`;
      selectionDetails.textContent = "";
      route.textContent = "";
      return;
    }
    if (data.vehicleType === null) {
      selectionTitle.textContent = `${strings.trafficDebugVehicleGone} · #${data.id}`;
      selectionDetails.textContent = "";
      route.textContent = "";
      return;
    }
    selectionTitle.textContent = `${data.vehicleType} · #${data.id}`;
    const currentLane = data.currentLaneId ?? "—";
    const goal = data.currentGoal ?? "—";
    const stuck =
      data.stuckTimeSeconds === null
        ? "—"
        : `${data.stuckTimeSeconds.toLocaleString(undefined, {
            maximumFractionDigits: 1,
          })} s`;
    selectionDetails.textContent = `${strings.trafficDebugCurrentLane}: ${currentLane} · ${strings.trafficDebugGoal}: ${goal} · ${strings.trafficDebugStuckTime}: ${stuck}`;
    const routeItems = data.route ?? [];
    route.textContent = routeItems.length
      ? `${strings.trafficDebugRoute}: ${routeItems.join(" → ")}`
      : `${strings.trafficDebugRoute}: ${strings.trafficDebugNoRoute}`;
  };
  const setSelectedVehicle = (vehicleId: string | undefined) => {
    if (state.selectedVehicleId === vehicleId) return;
    state.selectedVehicleId = vehicleId;
    renderSelection();
    options.onChange(getState());
  };

  toggle.addEventListener("click", () => {
    state.open = !state.open;
    panel.hidden = !state.open;
    toggle.setAttribute("aria-expanded", String(state.open));
    options.onChange(getState());
  });
  reportMode.addEventListener("click", () => {
    reportModeEnabled = !reportModeEnabled;
    root.dataset.reportMode = String(reportModeEnabled);
    reportMode.setAttribute("aria-pressed", String(reportModeEnabled));
    options.onReportMode(reportModeEnabled);
  });

  if (options.initialReportMode) {
    reportMode.click();
  }
  options.onChange(getState());

  return {
    root,
    get isOpen() {
      return state.open;
    },
    getState,
    setSelectedVehicle,
    update(data) {
      statValues.get("activeVehicles")!.textContent =
        data.counters.activeVehicles.toLocaleString();
      statValues.get("tripsPerMinute")!.textContent =
        data.counters.tripsPerMinute.toLocaleString();
      statValues.get("stuckVehicles")!.textContent =
        data.counters.stuckVehicles.toLocaleString();
      statValues.get("removedVehicles")!.textContent = (
        data.counters.stuckRemovals + data.counters.removedLaneAgents
      ).toLocaleString();
      statValues.get("simulationTick")!.textContent =
        data.counters.simulationTick.toLocaleString();
      if (!hasRoutingFrame) {
        statValues.get("routes")!.textContent =
          `${data.counters.routeTrees.toLocaleString()} ${strings.trafficDebugTrees} / ` +
          `${data.counters.routeTreeBuilds.toLocaleString()} ${strings.trafficDebugBuilds}, ` +
          `${data.counters.routeTreeMs.toFixed(2)} ms`;
      }
      renderSelection(data.selectedVehicle ?? undefined);
    },
    updateFrame(tick, count, stats) {
      const now = performance.now();
      if (now - lastFrameUpdate < GAME_CONSTANTS.debug.overlayRefreshIntervalMs)
        return;
      lastFrameUpdate = now;
      statValues.get("activeVehicles")!.textContent = count.toLocaleString();
      statValues.get("simulationTick")!.textContent = tick.toLocaleString();
      if (stats) {
        hasRoutingFrame = true;
        statValues.get("tickDuration")!.textContent =
          `${stats.tickMs.average.toFixed(2)} ms avg / ${stats.tickMs.max.toFixed(2)} ms max`;
        statValues.get("frameDelay")!.textContent =
          `${Math.max(0, stats.elapsedSeconds * 1000).toFixed(2)} ms`;
        statValues.get("lostTime")!.textContent =
          `${stats.lostSeconds.toFixed(3)} s`;
        statValues.get("intersectionWait")!.textContent = (
          stats.stopReasons?.intersectionWait ?? 0
        ).toLocaleString();
        statValues.get("conflictZone")!.textContent = (
          stats.stopReasons?.conflictZone ?? 0
        ).toLocaleString();
        statValues.get("mergeWait")!.textContent = (
          stats.stopReasons?.mergeWait ?? 0
        ).toLocaleString();
        statValues.get("noRoute")!.textContent = (
          stats.stopReasons?.noRoute ?? 0
        ).toLocaleString();
        statValues.get("zoneEdge")!.textContent = (
          stats.stopReasons?.zoneEdge ?? 0
        ).toLocaleString();
        statValues.get("closedLane")!.textContent = (
          stats.stopReasons?.closedLane ?? 0
        ).toLocaleString();
        statValues.get("queue")!.textContent = (
          stats.stopReasons?.queue ?? 0
        ).toLocaleString();
        statValues.get("routes")!.textContent =
          `${stats.routing.searches.toLocaleString()} ${strings.trafficDebugSearches} / ` +
          `${stats.routing.searchMs.toFixed(2)} ms / ` +
          `${stats.routing.searchMsMax.toFixed(2)} ms ${strings.trafficDebugMaximum} / ` +
          `${stats.routing.cacheHits.toLocaleString()} ${strings.trafficDebugHits} / ` +
          `${stats.routing.cacheMisses.toLocaleString()} ${strings.trafficDebugMisses} / ` +
          `${stats.routing.nodesExpanded.toLocaleString()} ${strings.trafficDebugNodes} / ` +
          `${stats.routing.trees.toLocaleString()} ${strings.trafficDebugTrees} ` +
          `(${Math.round(stats.routing.treeBytes / 1024).toLocaleString()} KB) / ` +
          `${stats.routing.treeBuilds.toLocaleString()} ${strings.trafficDebugBuilds}, ` +
          `${stats.routing.treeMs.toFixed(2)} ms / ` +
          `${strings.trafficDebugQueueMetric} ${stats.routing.queueLen.toLocaleString()} / ` +
          `${stats.routing.queueWaitSMax.toFixed(2)} s ${strings.trafficDebugMaxWait} / ` +
          `${stats.routing.tripsWaitingRoute.toLocaleString()} ${strings.trafficDebugWaiting} / ` +
          `${(stats.routing.routeLocalMs ?? 0).toFixed(2)} ms local / ` +
          `${(stats.routing.routePartial ?? 0).toLocaleString()} partial`;
      }
    },
    dispose() {
      root.remove();
      options.onReportMode(false);
    },
  };
}
