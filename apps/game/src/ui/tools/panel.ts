import { createIcon, type IconName } from "../icons";
import {
  BUILDING_CATALOG,
  buildingCatalogEntry,
  type BuildingCatalogEntry,
} from "../../render/building-catalog";
import { UI_STRINGS } from "../strings";
import {
  TOOL_REGISTRY,
  buildingAssetId,
  buildingToolId,
  type ActiveToolId,
  type CategoryId,
  type ToggleId,
  type ToolLabelKey,
} from "./registry";
import { createToolSubmenu, type ToolSubmenuRow } from "./submenu";

const buildingLabel = (entry: BuildingCatalogEntry) =>
  entry.name?.en ?? entry.label.replaceAll("_", " ");

export const TOOL_CHANGE_EVENT = "toolchange";

export interface ToolChangeDetail {
  id: ActiveToolId | null;
}

export interface BuildToolsPanel {
  root: HTMLElement;
  readonly currentTool: ActiveToolId | null;
  setCurrentTool(tool: ActiveToolId | null): void;
  setSubmenuRows(rows: readonly ToolSubmenuRow[]): void;
  setHistoryRow(row: ToolSubmenuRow): void;
  setToggle(id: ToggleId, enabled: boolean): void;
  close(): void;
  dispose(): void;
}

let lastCategory: CategoryId | null = null;

export function createBuildToolsPanel(
  container: HTMLElement,
  options: {
    graphVisible: boolean;
    onToolChange(tool: ActiveToolId | null): void;
    onToggle(id: ToggleId, enabled: boolean): void;
    onUnavailable(reason: string): void;
    onError(error: Error): void;
  },
): BuildToolsPanel {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const labels: Record<ToolLabelKey, string> = {
    ...strings.roadProfiles,
    roadsTitle: strings.roadsTitle,
    terrainTitle: strings.terrainTitle,
    demolishTitle: strings.demolishTitle,
    eyedropperTitle: strings.eyedropperTitle,
    debugTitle: strings.debugTitle,
    toolRaise: strings.toolRaise,
    buildToolLower: strings.buildToolLower,
    toolSmooth: strings.toolSmooth,
    buildToolWater: strings.buildToolWater,
    debugHome: strings.debugHome,
    debugWork: strings.debugWork,
    debugShop: strings.debugShop,
    debugWarehouse: strings.debugWarehouse,
    debugRemoveMarker: strings.debugRemoveMarker,
    debugMarkerSize: strings.debugMarkerSize,
    debugMarkerSizeDecrease: strings.debugMarkerSizeDecrease,
    debugMarkerSizeIncrease: strings.debugMarkerSizeIncrease,
    debugMarkerSizeMinimum: strings.debugMarkerSizeMinimum,
    debugMarkerSizeMaximum: strings.debugMarkerSizeMaximum,
    debugWallType: strings.debugWallType,
    debugWallAuto: strings.debugWallAuto,
    debugWallRetaining: strings.debugWallRetaining,
    debugWallCliff: strings.debugWallCliff,
    debugWallQuay: strings.debugWallQuay,
    debugWallTypePrevious: strings.debugWallTypePrevious,
    debugWallTypeNext: strings.debugWallTypeNext,
    debugTrafficBench: strings.debugTrafficBench,
    debugTrafficBenchSize: strings.debugTrafficBenchSize,
    debugTrafficBenchVehicles: strings.debugTrafficBenchVehicles,
    debugTrafficBenchSeed: strings.debugTrafficBenchSeed,
    buildingsTitle: strings.buildingsTitle,
    zonesTitle: strings.zonesTitle,
    zoneResidential: strings.zoneResidential,
    zoneCommercial: strings.zoneCommercial,
    zoneOffice: strings.zoneOffice,
    zoneIndustrial: strings.zoneIndustrial,
    zoneLogistics: strings.zoneLogistics,
    zoneMixed: strings.zoneMixed,
    zoneClear: strings.zoneClear,
    zoneManualBuilding: strings.zoneManualBuilding,
    zoneLow: strings.zoneLow,
    zoneMedium: strings.zoneMedium,
    zoneHigh: strings.zoneHigh,
    zoneServices: strings.zoneServices,
    buildToolRoadGraph: strings.buildToolRoadGraph,
  };
  const root = document.createElement("section");
  root.className = "build-tools";
  root.dataset.currentTool = "";
  const shield = document.createElement("div");
  shield.className = "build-tools__shield";
  shield.hidden = true;
  shield.setAttribute("aria-hidden", "true");
  const panel = document.createElement("section");
  panel.className = "build-tools__panel";
  panel.id = "build-tools-panel";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", strings.buildToolsTitle);
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "build-tools__toggle";
  toggle.setAttribute("aria-label", strings.buildToolsTitle);
  toggle.setAttribute("aria-controls", panel.id);
  toggle.setAttribute("aria-expanded", "false");
  toggle.title = strings.buildToolsTitle;
  toggle.append(createIcon("hammer"));
  const currentToolButton = document.createElement("button");
  currentToolButton.type = "button";
  currentToolButton.className = "build-tools__current";
  currentToolButton.hidden = true;
  currentToolButton.setAttribute("aria-controls", panel.id);
  currentToolButton.setAttribute("aria-expanded", "false");
  const header = document.createElement("header");
  header.className = "build-tools__header";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "build-tools__back";
  back.textContent = `‹ ${strings.back}`;
  const path = document.createElement("nav");
  path.className = "build-tools__path";
  path.setAttribute("aria-label", strings.buildToolsPath);
  header.append(back, path);
  const grid = document.createElement("div");
  grid.className = "build-tools__grid";
  panel.append(header, grid);
  const submenu = createToolSubmenu(options.onUnavailable);
  root.append(shield, panel, submenu.root, currentToolButton, toggle);
  container.append(root);

  let currentCategory = lastCategory;
  let currentTool: ActiveToolId | null = null;
  let toolRows: readonly ToolSubmenuRow[] = [];
  let historyRow: ToolSubmenuRow | undefined;
  const toggleValues: Record<ToggleId, boolean> = {
    "road-graph": options.graphVisible,
  };
  const toggleButtons = new Map<ToggleId, HTMLButtonElement>();
  const shieldPointers = new Set<number>();
  let pendingClose = false;

  const category = (id: CategoryId) => {
    const entry = TOOL_REGISTRY.find(
      (item) => item.kind === "category" && item.id === id,
    );
    if (!entry || entry.kind !== "category") {
      throw new Error(`Unknown tool category: ${id}`);
    }
    return entry;
  };
  const setToggle = (id: ToggleId, enabled: boolean) => {
    toggleValues[id] = enabled;
    toggleButtons.get(id)?.setAttribute("aria-pressed", String(enabled));
  };
  const renderSubmenuRows = () => {
    submenu.setRows(historyRow ? [...toolRows, historyRow] : toolRows);
  };
  const toolDetails = (
    tool: ActiveToolId,
  ): { icon: IconName; label: string; parent: CategoryId | null } => {
    if (tool === "flatten") {
      return { icon: "terrain", label: strings.toolFlatten, parent: "terrain" };
    }
    if (tool === "erase") {
      return {
        icon: "water",
        label: strings.toolEraseWater,
        parent: "terrain",
      };
    }
    const buildingId = buildingAssetId(tool);
    if (buildingId !== undefined) {
      const building = buildingCatalogEntry(buildingId);
      return {
        icon: "building",
        label: building ? buildingLabel(building) : buildingId,
        parent: "manual-buildings",
      };
    }
    const entry = TOOL_REGISTRY.find(
      (item) => item.kind === "tool" && item.id === tool,
    );
    if (!entry || entry.kind !== "tool") {
      throw new Error(`Unknown tool: ${tool}`);
    }
    return {
      icon: entry.icon,
      label: labels[entry.labelKey],
      parent: entry.parent,
    };
  };
  const updateControls = () => {
    submenu.root.hidden = currentTool === null || !panel.hidden;
    toggle.replaceChildren(
      createIcon(currentTool === null ? "hammer" : "close"),
    );
    if (currentTool === null) {
      toggle.setAttribute("aria-label", strings.buildToolsTitle);
      toggle.setAttribute("aria-controls", panel.id);
      toggle.setAttribute("aria-expanded", String(!panel.hidden));
      toggle.title = strings.buildToolsTitle;
      currentToolButton.hidden = true;
      return;
    }
    const details = toolDetails(currentTool);
    toggle.setAttribute("aria-label", strings.buildToolReset);
    toggle.removeAttribute("aria-controls");
    toggle.removeAttribute("aria-expanded");
    toggle.title = strings.buildToolReset;
    const label = `${strings.buildToolChange}: ${details.label}`;
    currentToolButton.setAttribute("aria-label", label);
    currentToolButton.setAttribute("aria-expanded", String(!panel.hidden));
    currentToolButton.title = label;
    currentToolButton.replaceChildren(createIcon(details.icon));
    currentToolButton.hidden = false;
  };
  const setCurrentTool = (tool: ActiveToolId | null) => {
    if (currentTool === tool) return;
    currentTool = tool;
    currentCategory = null;
    lastCategory = null;
    toolRows = [];
    renderSubmenuRows();
    root.dataset.currentTool = tool ?? "";
    updateControls();
    options.onToolChange(tool);
    root.dispatchEvent(
      new CustomEvent<ToolChangeDetail>(TOOL_CHANGE_EVENT, {
        bubbles: true,
        detail: { id: tool },
      }),
    );
  };
  const hide = () => {
    panel.hidden = true;
    shield.hidden = true;
    root.classList.remove("build-tools--open");
    pendingClose = false;
    updateControls();
    (currentTool === null ? toggle : currentToolButton).focus({
      preventScroll: true,
    });
  };
  const close = () => {
    if (panel.hidden) return;
    if (shieldPointers.size > 0) {
      pendingClose = true;
      return;
    }
    hide();
  };
  const render = () => {
    const segments: string[] = [strings.buildToolsTitle];
    let id = currentCategory;
    while (id !== null) {
      const entry = category(id);
      segments.splice(1, 0, labels[entry.labelKey]);
      id = entry.parent;
    }
    path.textContent = segments.join(" › ");
    back.hidden = currentCategory === null;
    toggleButtons.clear();
    grid.replaceChildren();
    for (const entry of TOOL_REGISTRY) {
      if (entry.parent !== currentCategory) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "build-tools__item";
      button.dataset.toolId = entry.id;
      button.dataset.kind = entry.kind;
      button.setAttribute("aria-label", labels[entry.labelKey]);
      const icon = createIcon(entry.icon);
      const label = document.createElement("span");
      label.textContent = labels[entry.labelKey];
      button.append(icon, label);
      if (entry.kind === "category") {
        button.addEventListener("click", () => {
          currentCategory = entry.id;
          lastCategory = currentCategory;
          render();
        });
      } else if (entry.kind === "toggle") {
        button.setAttribute("aria-pressed", String(toggleValues[entry.id]));
        toggleButtons.set(entry.id, button);
        button.addEventListener("click", () => {
          const enabled = !toggleValues[entry.id];
          try {
            options.onToggle(entry.id, enabled);
            setToggle(entry.id, enabled);
          } catch (error) {
            options.onError(
              error instanceof Error ? error : new Error(String(error)),
            );
          }
        });
      } else {
        button.setAttribute("aria-pressed", String(currentTool === entry.id));
        button.addEventListener("click", () => {
          setCurrentTool(entry.id);
          currentCategory = null;
          lastCategory = null;
          close();
        });
      }
      grid.append(button);
    }
    const manualCategory =
      currentCategory !== null &&
      (currentCategory.startsWith("manual-") || currentCategory === "manual-buildings");
    if (manualCategory) {
      let categoryPrefix: string | undefined;
      if (currentCategory === "manual-residential-low")
        categoryPrefix = "residential/low";
      else if (currentCategory === "manual-residential-medium")
        categoryPrefix = "residential/medium";
      else if (currentCategory === "manual-residential-high")
        categoryPrefix = "residential/high";
      else if (currentCategory === "manual-commercial-low")
        categoryPrefix = "commercial/low";
      else if (currentCategory === "manual-commercial-high")
        categoryPrefix = "commercial/high";
      else if (currentCategory === "manual-office-low")
        categoryPrefix = "office/low";
      else if (currentCategory === "manual-office-high")
        categoryPrefix = "office/high";
      else if (currentCategory === "manual-industrial-light")
        categoryPrefix = "industrial/light";
      else if (currentCategory === "manual-industrial-heavy")
        categoryPrefix = "industrial/heavy";
      else if (currentCategory === "manual-logistics")
        categoryPrefix = "logistics";
      else if (currentCategory === "manual-mixed")
        categoryPrefix = "mixed";
      else if (currentCategory === "manual-services")
        categoryPrefix = "civic/";

      if (categoryPrefix) {
        for (const building of BUILDING_CATALOG) {
          if (
            building.status !== "approved" ||
            (categoryPrefix.endsWith("/") &&
              !building.category?.startsWith(categoryPrefix)) ||
            (!categoryPrefix.endsWith("/") &&
              building.category !== categoryPrefix)
          )
            continue;
          const id = buildingToolId(building.assetId);
          const name = buildingLabel(building);
          const button = document.createElement("button");
          button.type = "button";
          button.className = "build-tools__item build-tools__item--building";
          button.dataset.toolId = id;
          button.dataset.kind = "tool";
          button.setAttribute("aria-label", name.toLocaleLowerCase());
          button.setAttribute("aria-pressed", String(currentTool === id));
          const thumbnail = document.createElement("img");
          thumbnail.className = "build-tools__thumbnail";
          thumbnail.src = building.thumbnail;
          thumbnail.alt = "";
          thumbnail.loading = "lazy";
          const label = document.createElement("span");
          label.textContent = `${name} · ${building.size[0]}×${building.size[1]}`;
          button.append(thumbnail, label);
          button.addEventListener("click", () => {
            setCurrentTool(id);
            currentCategory = null;
            lastCategory = null;
            close();
          });
          grid.append(button);
        }
      }
    }
  };
  const open = () => {
    render();
    shield.hidden = false;
    panel.hidden = false;
    root.classList.add("build-tools--open");
    updateControls();
  };
  toggle.addEventListener("click", () => {
    if (currentTool !== null) {
      setCurrentTool(null);
      close();
    } else if (panel.hidden) open();
    else close();
  });
  currentToolButton.addEventListener("click", () => {
    if (!panel.hidden) {
      close();
      return;
    }
    if (currentTool === null) return;
    currentCategory = toolDetails(currentTool).parent;
    lastCategory = currentCategory;
    open();
  });
  back.addEventListener("click", () => {
    if (currentCategory === null) return;
    currentCategory = category(currentCategory).parent;
    lastCategory = currentCategory;
    render();
  });
  shield.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    event.stopPropagation();
    shieldPointers.add(event.pointerId);
    shield.setPointerCapture(event.pointerId);
  });
  const finishShieldPointer = (event: PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    shieldPointers.delete(event.pointerId);
    if (event.type === "pointerup") pendingClose = true;
    if (pendingClose && shieldPointers.size === 0) hide();
  };
  shield.addEventListener("pointerup", finishShieldPointer);
  shield.addEventListener("pointercancel", finishShieldPointer);
  const keydown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !panel.hidden) {
      event.preventDefault();
      close();
    }
  };
  document.addEventListener("keydown", keydown);

  return {
    root,
    get currentTool() {
      return currentTool;
    },
    setCurrentTool,
    setSubmenuRows(rows) {
      toolRows = rows;
      renderSubmenuRows();
    },
    setHistoryRow(row) {
      historyRow = row;
      renderSubmenuRows();
    },
    setToggle,
    close,
    dispose() {
      document.removeEventListener("keydown", keydown);
      root.remove();
    },
  };
}
