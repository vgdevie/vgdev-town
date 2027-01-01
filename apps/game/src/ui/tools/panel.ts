/** createBuildToolsPanel: build tool categories, toggles and submenu; emits toolchange events. */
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
  buildingFolder,
  buildingToolId,
  type ActiveToolId,
  type CategoryId,
  type ToggleId,
  type ToolLabelKey,
} from "./registry";
import { createToolSubmenu, type ToolSubmenuRow } from "./submenu";
import { createTile } from "./tile";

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
    zonesTitle: strings.zonesTitle,
    zoneLogistics: strings.zoneLogistics,
    zoneMixed: strings.zoneMixed,
    zoneResidentialLow: strings.zoneResidentialLow,
    zoneResidentialMedium: strings.zoneResidentialMedium,
    zoneResidentialHigh: strings.zoneResidentialHigh,
    zoneCommercialLow: strings.zoneCommercialLow,
    zoneCommercialHigh: strings.zoneCommercialHigh,
    zoneOfficeLow: strings.zoneOfficeLow,
    zoneOfficeHigh: strings.zoneOfficeHigh,
    zoneIndustrialLow: strings.zoneIndustrialLow,
    zoneIndustrialHigh: strings.zoneIndustrialHigh,
    ...strings.toolFolders,
    zoneModeLabel: strings.zoneModeLabel,
    zoneModeZones: strings.zoneModeZones,
    zoneModeManual: strings.zoneModeManual,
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
  back.setAttribute("aria-label", strings.back);
  back.title = strings.back;
  back.append(createIcon("arrow-left"));
  const path = document.createElement("nav");
  path.className = "build-tools__path";
  path.setAttribute("aria-label", strings.buildToolsPath);
  header.append(back, path);
  const zoneModeControl = document.createElement("label");
  zoneModeControl.className = "build-tools__zone-mode";
  const zoneModeZones = document.createElement("span");
  zoneModeZones.textContent = strings.zoneModeZones;
  const zoneModeSwitch = document.createElement("input");
  zoneModeSwitch.type = "checkbox";
  zoneModeSwitch.setAttribute("role", "switch");
  zoneModeSwitch.setAttribute("aria-label", strings.zoneModeLabel);
  zoneModeSwitch.checked = true;
  const zoneModeManual = document.createElement("span");
  zoneModeManual.textContent = strings.zoneModeManual;
  // The knob sits on the right when zones are on, so "Zones" goes last.
  zoneModeControl.append(zoneModeManual, zoneModeSwitch, zoneModeZones);
  const grid = document.createElement("div");
  grid.className = "build-tools__grid";
  panel.append(header, zoneModeControl, grid);
  const submenu = createToolSubmenu(options.onUnavailable);

  let currentCategory = lastCategory;
  let currentTool: ActiveToolId | null = null;
  let manualZoneSelection: ActiveToolId | undefined;
  let toolRows: readonly ToolSubmenuRow[] = [];
  let historyRow: ToolSubmenuRow | undefined;
  const toggleValues: Record<ToggleId, boolean> = {
    "road-graph": options.graphVisible,
  };
  const toggleButtons = new Map<ToggleId, HTMLButtonElement>();
  const shieldPointers = new Set<number>();
  let manualPlacement = false;
  let pendingClose = false;
  const quickTools = document.createElement("div");
  quickTools.className = "build-tools__quick-tools";
  for (const id of ["demolish", "eyedropper"] as const) {
    const entry = TOOL_REGISTRY.find((item) => item.id === id);
    if (!entry || entry.kind !== "tool") {
      throw new Error(`Unknown quick tool: ${id}`);
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "build-tools__quick-tool";
    button.dataset.toolId = entry.id;
    button.dataset.kind = entry.kind;
    button.setAttribute("aria-label", labels[entry.labelKey]);
    button.title = labels[entry.labelKey];
    button.append(createIcon(entry.icon));
    button.addEventListener("click", () => setCurrentTool(entry.id));
    quickTools.append(button);
  }
  root.append(
    shield,
    panel,
    submenu.root,
    currentToolButton,
    quickTools,
    toggle,
  );
  container.append(root);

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
        parent: "nature",
      };
    }
    const buildingId = buildingAssetId(tool);
    if (buildingId !== undefined) {
      const building = buildingCatalogEntry(buildingId);
      return {
        icon: "building",
        label: building ? buildingLabel(building) : buildingId,
        parent: buildingFolder(building?.category) ?? "zones",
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
  const zoneCategories: Partial<Record<ActiveToolId, string>> = {
    "zone-residential-low": "residential/low",
    "zone-residential-medium": "residential/medium",
    "zone-residential-high": "residential/high",
    "zone-commercial-low": "commercial/low",
    "zone-commercial-high": "commercial/high",
    "zone-office-low": "office/low",
    "zone-office-high": "office/high",
    "zone-industrial-low": "industrial/light",
    "zone-industrial-high": "industrial/heavy",
    "zone-logistics": "logistics",
    "zone-mixed": "mixed",
  };
  const zoneCategoryPrefix = (tool: ActiveToolId) => zoneCategories[tool];
  const manualCategories = new Set(Object.values(zoneCategories));
  const buildings = new Map<string, BuildingCatalogEntry[]>();
  for (const building of BUILDING_CATALOG) {
    if (building.status !== "approved" || !building.category) continue;
    const key =
      buildingFolder(building.category) ??
      (manualCategories.has(building.category) ? building.category : undefined);
    if (!key) continue;
    const list = buildings.get(key) ?? [];
    list.push(building);
    buildings.set(key, list);
  }
  const visibleCategories = new Set<CategoryId>();
  function markVisible(id: CategoryId | null) {
    while (id !== null && !visibleCategories.has(id)) {
      visibleCategories.add(id);
      id = category(id).parent;
    }
  }
  for (const entry of TOOL_REGISTRY) {
    if (entry.kind !== "category") markVisible(entry.parent);
    else if (buildings.has(entry.id)) markVisible(entry.id);
  }
  const renderBuildingChoices = (key: string) => {
    for (const building of buildings.get(key) ?? []) {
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
      label.className = "build-tools__caption";
      label.textContent = name;
      const size = document.createElement("span");
      size.className = "build-tools__size";
      size.textContent = `${building.size[0]}×${building.size[1]}`;
      button.title = `${name} · ${size.textContent}`;
      button.append(thumbnail, label, size);
      button.addEventListener("click", () => {
        setCurrentTool(id);
        currentCategory = null;
        lastCategory = null;
        close();
      });
      grid.append(button);
    }
  };
  const updateControls = () => {
    const submenuVisible = currentTool !== null && panel.hidden;
    submenu.root.hidden = !submenuVisible;
    quickTools.hidden = !panel.hidden || currentTool !== null;
    root.classList.toggle("build-tools--tool-active", submenuVisible);
    for (const button of quickTools.querySelectorAll("button")) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.toolId === currentTool),
      );
    }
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
    manualZoneSelection = undefined;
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
    if (manualZoneSelection !== undefined) {
      const selectedZone = TOOL_REGISTRY.find(
        (entry) => entry.id === manualZoneSelection,
      );
      if (!selectedZone) {
        throw new Error(`Unknown manual zone: ${manualZoneSelection}`);
      }
      segments.push(labels[selectedZone.labelKey]);
    }
    path.textContent = segments.join(" › ");
    // At the root the path only repeats the button the player just pressed.
    path.classList.toggle("visually-hidden", segments.length === 1);
    back.hidden = currentCategory === null && manualZoneSelection === undefined;
    zoneModeControl.hidden =
      currentCategory !== "zones" || manualZoneSelection !== undefined;
    zoneModeSwitch.checked = !manualPlacement;
    toggleButtons.clear();
    grid.dataset.category = manualZoneSelection
      ? "buildings"
      : (currentCategory ?? "root");
    grid.replaceChildren();
    for (const entry of TOOL_REGISTRY) {
      if (
        manualZoneSelection !== undefined ||
        entry.parent !== currentCategory ||
        (entry.kind === "category" && !visibleCategories.has(entry.id)) ||
        (currentCategory === "zones" &&
          manualPlacement &&
          entry.kind === "tool" &&
          !buildings.has(zoneCategoryPrefix(entry.id) ?? "")) ||
        (currentCategory === null &&
          (entry.id === "demolish" || entry.id === "eyedropper"))
      )
        continue;
      const button = createTile(
        entry.id,
        entry.icon,
        strings.tileLabels[entry.id] ?? labels[entry.labelKey],
      );
      button.dataset.kind = entry.kind;
      button.setAttribute("aria-label", labels[entry.labelKey]);
      button.title = labels[entry.labelKey];
      if (entry.kind === "category") {
        button.setAttribute(
          "aria-pressed",
          String(
            currentTool !== null &&
              toolDetails(currentTool).parent === entry.id,
          ),
        );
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
        const selectedBuilding = buildingAssetId(currentTool);
        const matchesCategory =
          manualPlacement &&
          selectedBuilding !== undefined &&
          zoneCategoryPrefix(entry.id) !== undefined &&
          buildingCatalogEntry(selectedBuilding)?.category ===
            zoneCategoryPrefix(entry.id);
        button.setAttribute(
          "aria-pressed",
          String(
            matchesCategory ||
              (currentTool === entry.id &&
                !(currentCategory === "zones" && manualPlacement)),
          ),
        );
        button.addEventListener("click", () => {
          if (
            currentCategory === "zones" &&
            !zoneModeSwitch.checked &&
            zoneCategoryPrefix(entry.id) !== undefined
          ) {
            manualZoneSelection = entry.id;
            render();
            return;
          }
          setCurrentTool(entry.id);
          currentCategory = null;
          lastCategory = null;
          close();
        });
      }
      grid.append(button);
    }
    if (manualZoneSelection !== undefined) {
      const categoryPrefix = zoneCategoryPrefix(manualZoneSelection);
      if (!categoryPrefix) {
        throw new Error(
          `No manual building category for ${manualZoneSelection}`,
        );
      }
      renderBuildingChoices(categoryPrefix);
    } else if (currentCategory !== null) {
      renderBuildingChoices(currentCategory);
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
    if (manualZoneSelection !== undefined) {
      manualZoneSelection = undefined;
      render();
      return;
    }
    if (currentCategory === null) return;
    currentCategory = category(currentCategory).parent;
    lastCategory = currentCategory;
    render();
  });
  zoneModeSwitch.addEventListener("change", () => {
    manualPlacement = !zoneModeSwitch.checked;
    manualZoneSelection = undefined;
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
